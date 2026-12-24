/**
 * 失败决策闭环 · 真浏览器验收（完全隔离的临时环境）。
 *
 * 跑法：node --experimental-strip-types tests/cdp-run-decisions.mjs
 *
 * 隔离边界：
 * - DSH_HOME、profile、会话库、工作区库都指向 tests/runs/decisions-<stamp>/home；
 * - 工作流数据目录指向 tests/runs/decisions-<stamp>/data；
 * - 本脚本自己起一个 headless Chrome（随机端口 + 私有 --user-data-dir），不碰现有 GUI；
 * - 看的是本次临时起的 dsh 实例（随机端口），不连用户的 DSH_BASE / 现有浏览器。
 * 结束时删掉临时 home 与 Chrome profile；失败时保留 data / workspace / 截图便于排查。
 *
 * 覆盖：Overview 三按钮 / 条件与终点步骤的 continue 闸门 / 多失败与 stop /
 * 历史 done+failed / cancelled 后的写入闸门 / 看板直调 replay 与冲突 /
 * 已有/没有 live agent 会话的通知诚实边界 / 非总览视图与关闭右栏时的全局提示 / 决定后旧提示消失 /
 * live owner 实例的真实鼠标点击 → 通知正文进入模型请求 → 脚本化假模型发 workflow_lite
 * 工具调用（resume / state）把 review 从 pending 推进到 done。
 */

import { spawn } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse, stringify } from 'yaml'
import { RunService } from '../src/host/runs/service.ts'
import { runCursor } from '../src/shared/runCursor.ts'
import {
  bootToCanvas,
  centerOf,
  mouseClick,
  screenshot,
  viewHubRun,
} from './lib/canvas-harness.mjs'
import { openPage, waitFor } from './lib/cdp-session.mjs'
import { rpc } from './lib/web-session.mjs'
import { installShotsCookie, startShotsEnv } from './support/shots-env.mjs'

/* ── 脚本化假模型：只服务「live owner 真实点击」用例 ──
 * 触发：请求最后一条是 user 决策通知，正文含目标实例 id 与 notice 抬头。
 * 之后每次收到工具结果（tool_call_id），依次回：
 *   resume(instance) → state(review running) → state(review done, summary) → 收尾文本。
 * 其它请求一律返回 undefined，走 mock 的默认回复（步骤 6 的 live 会话 RPC 测试不受影响）。
 */
const LIVE_TOOL = 'workflow_lite'
const LIVE_NOTICE_TITLE = '用户在画布上决定了失败的步骤怎么办'
const liveScript = { targetId: undefined, phase: 0 }
/* live stop：只认「停止」通知（步骤 review 第 1 轮失败 → 停止），收到后回一条收尾文本。 */
const liveStopScript = { targetId: undefined, phase: 0 }

function messageText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content))
    return content.map((part) => (typeof part === 'string' ? part : (part?.text ?? ''))).join('')
  return ''
}

function liveStopRespond(body) {
  const target = liveStopScript.targetId
  if (target === undefined || liveStopScript.phase !== 0) return undefined
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const last = messages[messages.length - 1]
  if (last === undefined || last.role !== 'user') return undefined
  const allText = messages.map((message) => messageText(message?.content)).join('\n')
  if (!allText.includes(`实例 ${target} · 工作流`) || !allText.includes(LIVE_NOTICE_TITLE))
    return undefined
  if (!allText.includes('步骤 review 第 1 轮失败 → 停止')) return undefined
  liveStopScript.phase = 1
  return { text: '收到停止决定，不再继续这个实例。' }
}

function liveRespond(body) {
  const stopped = liveStopRespond(body)
  if (stopped !== undefined) return stopped
  const target = liveScript.targetId
  if (target === undefined) return undefined
  const messages = Array.isArray(body?.messages) ? body.messages : []
  const last = messages[messages.length - 1]
  if (last === undefined) return undefined
  const allText = messages.map((message) => messageText(message?.content)).join('\n')
  if (process.env.E2E_DEBUG_LIVE === '1') {
    console.error(
      '[liveRespond]',
      JSON.stringify({
        phase: liveScript.phase,
        role: last.role,
        keys: Object.keys(last),
        hasTarget: allText.includes(`实例 ${target} · 工作流`),
        hasTitle: allText.includes(LIVE_NOTICE_TITLE),
        lastText: messageText(last.content).slice(0, 240).replace(/\s+/g, ' '),
      }),
    )
  }
  if (!allText.includes(`实例 ${target} · 工作流`) || !allText.includes(LIVE_NOTICE_TITLE)) {
    return undefined
  }
  const isToolResult =
    last.tool_call_id !== undefined || ['tool', 'toolResult', 'tool_result'].includes(last.role)
  const call = (id, args) => ({
    toolCalls: [{ id, name: LIVE_TOOL, arguments: args }],
  })
  if (last.role === 'user' && liveScript.phase === 0) {
    liveScript.phase = 1
    return call(`call_live_resume_${target}`, { action: 'resume', instance: target })
  }
  if (isToolResult) {
    if (liveScript.phase === 1) {
      liveScript.phase = 2
      return call(`call_live_running_${target}`, {
        action: 'state',
        instance: target,
        nodes: [{ id: 'review', status: 'running' }],
      })
    }
    if (liveScript.phase === 2) {
      liveScript.phase = 3
      return call(`call_live_done_${target}`, {
        action: 'state',
        instance: target,
        nodes: [
          {
            id: 'review',
            status: 'done',
            verdict: 'pass',
            summary: '按用户决定继续执行（E2E 假模型）',
          },
        ],
      })
    }
    if (liveScript.phase === 3) {
      liveScript.phase = 4
      return { text: '已按用户决定接着做完 review。' }
    }
  }
  return undefined
}

/* ── 隔离路径：所有可写目标都在 tests/runs/decisions-<stamp>/ 之下 ── */

const HERE = fileURLToPath(new URL('.', import.meta.url))
const STAMP = Date.now().toString(36)
const RUN_ROOT = join(HERE, 'runs', `decisions-${STAMP}`)
const HOME = join(RUN_ROOT, 'home')
const DATA = join(RUN_ROOT, 'data')
const WORKSPACE = join(RUN_ROOT, 'workspace')
const CHROME_PROFILE = join(RUN_ROOT, 'chrome-profile')
const REAL_DSH_HOME = join(homedir(), '.dsh')
const CHROME = process.env.CHROME ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'

if (!resolve(HOME).startsWith(resolve(HERE, 'runs'))) {
  throw new Error(`隔离失败：临时 home 不在 tests/runs 下：${HOME}`)
}
if (resolve(HOME).toLowerCase() === resolve(REAL_DSH_HOME).toLowerCase()) {
  throw new Error(`隔离失败：临时 home 与真实 DSH_HOME 相同：${HOME}`)
}

const NAME = `dec-${STAMP}`
const COND_NAME = `dec-cond-${STAMP}`
const OWNER_PREFIX = `e2e-decision-${STAMP}`

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/* ── 记录：不让一个断言失败中断整轮，最后统一汇总 ── */

let failures = 0
let step = 0
function pass(message) {
  step += 1
  console.log(`  ${String(step).padStart(2)} PASS  ${message}`)
}
function check(condition, message) {
  if (condition) pass(message)
  else {
    failures += 1
    step += 1
    console.error(`  ${String(step).padStart(2)} FAIL  ${message}`)
  }
}
function skip(message) {
  console.log(`     SKIP  ${message}`)
}

function must(outcome, what) {
  if (!outcome?.ok) throw new Error(`${what} 失败：${JSON.stringify(outcome)}`)
  return outcome.result
}

/* ── 图：主图（review 有失败边、通过边、无条件边）与终点图（cond 没有出边） ── */

const node = (id, label, x) => ({
  id,
  type: 'wfNode',
  position: { x, y: 0 },
  data: { label, prompt: `E2E 决策用例：${id}` },
})
const edge = (s, t, when) => ({
  id: when === undefined ? `${s}->${t}` : `${s}->${t}#${when}`,
  source: s,
  target: t,
  sourceHandle: null,
  targetHandle: null,
  ...(when === undefined ? {} : { data: { when } }),
})

const DOC_MAIN = {
  nodes: [
    node('scan', '侦察', 0),
    node('review', '审查', 240),
    node('fix', '修复', 240),
    node('report', '汇总', 480),
    node('done', '收尾', 720),
  ],
  edges: [
    edge('scan', 'review'),
    edge('review', 'report', 'pass'),
    edge('review', 'fix', 'fail'),
    edge('fix', 'review'),
    edge('report', 'done'),
    // review 的无条件出边：用户选「继续」时只沿这条走，不猜 pass / fail。
    edge('review', 'done'),
  ],
  viewport: { x: 0, y: 0, zoom: 1 },
  settings: { runState: true },
}

const DOC_COND = {
  nodes: [node('scan', '侦察', 0), node('review', '审查', 240), node('cond', '终点', 480)],
  edges: [edge('scan', 'review'), edge('review', 'cond')],
  viewport: { x: 0, y: 0, zoom: 1 },
  settings: { runState: true },
}

/* ── 状态读取 / 等待 ── */

const stateOf = async (path) => parse(await readFile(path, 'utf8'))

async function waitState(path, what, predicate, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  let last
  for (;;) {
    try {
      last = await stateOf(path)
      if (predicate(last)) return last
    } catch (error) {
      last = { __error: String(error) }
    }
    if (Date.now() > deadline) {
      throw new Error(`等状态超时（${what}）：${JSON.stringify(last)?.slice(0, 500)}`)
    }
    await sleep(200)
  }
}

const decisionEntry = (state, nodeId, round) =>
  (state.log ?? []).filter(
    (entry) => entry.event === 'decision' && entry.node === nodeId && entry.round === round,
  )

/* ── 隔离浏览器：自己起 headless Chrome，随机端口 + 私有 profile ── */

async function freePort() {
  return await new Promise((done, fail) => {
    const server = createServer()
    server.once('error', fail)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => done(port))
    })
  })
}

async function waitDevtools(port, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (response.ok) return
    } catch {
      // Chrome 还没起来，继续等。
    }
    if (Date.now() > deadline) throw new Error(`Chrome DevTools 没在 ${port} 就绪`)
    await sleep(200)
  }
}

function launchChrome(port) {
  const args = [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${CHROME_PROFILE}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-extensions',
    '--window-size=1600,1000',
    'about:blank',
  ]
  const child = spawn(CHROME, args, { stdio: 'ignore', windowsHide: true })
  return child
}

async function stopChrome(child) {
  if (!child || child.exitCode !== null) return
  const exited = new Promise((done) => child.once('exit', done))
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    })
  } else {
    child.kill('SIGTERM')
  }
  await Promise.race([exited, sleep(8000)])
}

/* ── UI 小工具 ── */

const cardSel = (nodeId) => `[data-testid="wl-run-decision"][data-node="${nodeId}"]`
const globalCardSel = (instanceId, nodeId) =>
  `[data-testid="wl-run-global-decision"][data-instance="${instanceId}"][data-node="${nodeId}"]`

async function overviewCards(page) {
  return await page.evaluate(`[...document.querySelectorAll('[data-testid="wl-run-decision"]')].map(
    (card) => ({
      node: card.dataset.node,
      round: Number(card.dataset.round),
      choices: [...card.querySelectorAll('[data-testid="wl-run-decide"]')].map((b) => b.dataset.choice),
    }),
  )`)
}

async function openHub(page) {
  const hasHub = await page.evaluate(`document.querySelector('[data-testid="wl-hub"]') !== null`)
  if (!hasHub) {
    await page.evaluate(`document.querySelector('[data-testid="wl-hub-open"]')?.click()`)
    await waitFor(page, `document.querySelector('[data-testid="wl-hub-runs"]') !== null`, {
      timeoutMs: 25000,
    })
  }
  await page.evaluate(
    `document.querySelector('[data-testid="wl-hub-runs"][aria-checked="false"]')?.click()`,
  )
}

async function openInstance(page, instanceId) {
  await openHub(page)
  await viewHubRun(page, instanceId)
  await waitFor(page, `document.querySelector('[data-testid="wl-root"]')?.dataset.mode === 'run'`, {
    timeoutMs: 25000,
  })
  await waitFor(page, `document.querySelector('[data-testid="wl-run-panel"]') !== null`, {
    timeoutMs: 25000,
  })
}

/** 等概览真正载入（注记框只会在概览 + state 就绪时出现）。 */
async function waitOverview(page, label) {
  const ok = await waitFor(page, `document.querySelector('[data-testid="wl-run-note"]') !== null`, {
    timeoutMs: 20000,
  }).then(
    () => true,
    () => false,
  )
  check(ok, `${label}：右栏概览载入`)
  return ok
}

async function waitCards(page, nodeId, timeoutMs = 12000) {
  return await waitFor(
    page,
    `document.querySelector(${JSON.stringify(cardSel(nodeId))}) !== null`,
    {
      timeoutMs,
    },
  ).then(
    () => true,
    () => false,
  )
}

async function waitNoCards(page, nodeId, timeoutMs = 15000) {
  return await waitFor(
    page,
    `document.querySelector(${JSON.stringify(cardSel(nodeId))}) === null`,
    { timeoutMs },
  ).then(
    () => true,
    () => false,
  )
}

async function clickOverview(page, nodeId, choice) {
  const selector = `${cardSel(nodeId)} [data-testid="wl-run-decide"][data-choice="${choice}"]`
  const exists = await page
    .evaluate(`document.querySelector(${JSON.stringify(selector)}) !== null`)
    .then(
      (value) => value === true,
      () => false,
    )
  if (!exists) return false
  await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
  return true
}

/**
 * 找一个按钮真正能被鼠标点中的位置：先滚到视野里；若被右上角全局浮层挡住，
 * 再在滚动容器里挪一挪（先滚到容器底，再按 20% 步长往下翻找露出的位置）。
 */
async function visibleButtonPoint(page, selector) {
  return await page.evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return { ok: false, reason: 'missing' };
    const probe = () => {
      const r = el.getBoundingClientRect();
      const x = Math.round(r.left + r.width / 2);
      const y = Math.round(r.top + r.height / 2);
      const hit = document.elementFromPoint(x, y);
      return {
        ok: hit !== null && (hit === el || el.contains(hit)),
        x, y,
        hit: hit === null ? null : (hit.dataset?.testid ?? hit.tagName),
        rect: { left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      };
    };
    for (const block of ['center', 'end']) {
      el.scrollIntoView({ block, inline: 'nearest' });
      const out = probe();
      if (out.ok) return out;
    }
    let node = el.parentElement;
    while (node !== null && node !== document.body) {
      const style = getComputedStyle(node);
      if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 4) {
        for (let i = 0; i < 8; i += 1) {
          node.scrollTop += Math.max(80, Math.round(node.clientHeight * 0.2));
          const out = probe();
          if (out.ok) return out;
        }
      }
      node = node.parentElement;
    }
    return probe();
  })()`)
}

const visibleGlobal = (instanceId, nodeId) =>
  `(() => {
     const el = document.querySelector(${JSON.stringify(globalCardSel(instanceId, nodeId))});
     if (!el) return false;
     const rect = el.getBoundingClientRect();
     const style = getComputedStyle(el);
     return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
   })()`

async function waitGlobal(page, instanceId, nodeId, timeoutMs) {
  return await waitFor(page, visibleGlobal(instanceId, nodeId), { timeoutMs }).then(
    () => true,
    () => false,
  )
}

async function clickGlobal(page, instanceId, nodeId, choice) {
  const selector = `${globalCardSel(instanceId, nodeId)} [data-testid="wl-run-decide"][data-choice="${choice}"]`
  const exists = await page
    .evaluate(`document.querySelector(${JSON.stringify(selector)}) !== null`)
    .then(
      (value) => value === true,
      () => false,
    )
  if (!exists) return false
  await page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
  return true
}

async function waitGlobalGone(page, instanceId, nodeId, timeoutMs = 15000) {
  return await waitFor(
    page,
    `document.querySelector(${JSON.stringify(globalCardSel(instanceId, nodeId))}) === null`,
    { timeoutMs },
  ).then(
    () => true,
    () => false,
  )
}

/* ── 主流程 ── */

let env
let chrome
let page
let cleaned = false
let runOk = false

async function cleanup() {
  if (cleaned) return
  cleaned = true
  try {
    page?.close()
  } catch {
    // ignore
  }
  try {
    await env?.stop?.()
  } catch (error) {
    console.error(`停 dsh 实例出错：${String(error)}`)
  }
  await stopChrome(chrome).catch(() => {})
  // 一次性的家与 Chrome profile 一律删；失败时保留 data/workspace/截图便于排查。
  await rm(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {})
  await rm(CHROME_PROFILE, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
    () => {},
  )
  if (runOk) {
    await rm(RUN_ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
      () => {},
    )
  }
}

let continueInstance
let terminalInstance
let multiInstance
let historyInstance
let cancelInstance
let liveInstance
let liveClickInstance
let liveStopInstance
let globalInstance
let focusInstance

try {
  await mkdir(RUN_ROOT, { recursive: true })
  env = await startShotsEnv({
    home: HOME,
    dataDir: DATA,
    workspaceDir: WORKSPACE,
    mockOptions: { respond: liveRespond },
  })

  // 隔离自检：实际生效的 home / 基址不是用户的。
  check(process.env.DSH_HOME === HOME, `DSH_HOME 指向本次临时 home（${HOME}）`)
  check(!resolve(process.env.DSH_HOME).startsWith(resolve(REAL_DSH_HOME)), '未使用真实 ~/.dsh')
  check(!env.base.includes(':64588'), `DSH 实例在临时端口（${env.base}），不是现有 GUI`)
  console.log(`  临时根：${RUN_ROOT}`)
  console.log(`  DSH：${env.base}，会话：${env.sessionId}`)

  const runs = new RunService({ dataDir: () => DATA, validate: () => [] })
  const sessionRef = (owner) => ({ id: owner, cwd: WORKSPACE })
  const ownerOf = (tag) => `${OWNER_PREFIX}-${tag}`

  // 保存两张图：先 create 再 load 拿 hash，save 必带 baseHash。
  const saveGraph = async (name, document) => {
    await rpc('graph/create', { name })
    const disk = await rpc('graph/load', { name })
    await rpc('graph/save', { name, document, baseHash: disk.hash })
    return (await rpc('graph/load', { name })).document
  }
  const docMain = await saveGraph(NAME, DOC_MAIN)
  const docCond = await saveGraph(COND_NAME, DOC_COND)

  const newInstance = async (tag, workflow, document, owner = ownerOf(tag)) => {
    const result = must(
      await runs.prepare({
        workflow,
        document,
        session: { id: owner, cwd: WORKSPACE },
        goal: `失败决策 E2E：${tag}`,
      }),
      `建实例 ${tag}`,
    )
    if (typeof result.statePath !== 'string') {
      throw new Error(`实例 ${tag} 没有 statePath：${JSON.stringify(result)}`)
    }
    return { tag, id: result.id, owner, statePath: result.statePath }
  }

  const seedFail = async (instance, nodes) => {
    must(
      await runs.state(instance.id, sessionRef(instance.owner), {
        status: 'running',
        nodes: { scan: { status: 'done' }, ...nodes },
      }),
      `写种子失败状态：${instance.tag}`,
    )
    return await stateOf(instance.statePath)
  }

  // 1) 主图：review 失败（有失败边/通过边/无条件边；continue 应合法）。
  continueInstance = await newInstance('continue', NAME, docMain)
  const s1 = await seedFail(continueInstance, {
    review: { status: 'failed', error: '审查失败：断言 1 不成立' },
  })
  check(
    s1.status === 'waiting' && s1.nodes.review.status === 'failed',
    '种子：review failed → 整体自动 waiting',
  )
  check(
    runCursor(docMain, s1).pendingDecisions.length === 1 &&
      runCursor(docMain, s1).pendingDecisions[0].node === 'review',
    '种子：runCursor 报出 review 第 1 轮待决定',
  )

  // 2) 终点图：cond 是终点（没有无条件出边；continue 不可用）。
  terminalInstance = await newInstance('terminal', COND_NAME, docCond)
  await seedFail(terminalInstance, {
    review: { status: 'done' },
    cond: { status: 'failed', error: '终点步骤失败：没有可继续的下游' },
  })

  // 3) 双失败：一次提交两个 failed（守卫在有待决定失败时会拦住第二次写入）。
  multiInstance = await newInstance('multi', NAME, docMain)
  await seedFail(multiInstance, {
    review: { status: 'failed', error: '审查失败：多失败' },
    fix: { status: 'failed', error: '修复失败：多失败' },
  })
  const multiState = await stateOf(multiInstance.statePath)
  const multiPending = runCursor(docMain, multiState).pendingDecisions.map((item) => item.node)
  check(
    multiPending.includes('review') && multiPending.includes('fix') && multiPending.length === 2,
    `双失败：待决定 ${JSON.stringify(multiPending)}`,
  )

  // 4) 历史数据：整体 done + 一个 failed 步骤（旧版本可能产生这种组合）。
  historyInstance = await newInstance('history', NAME, docMain)
  {
    const legacy = await stateOf(historyInstance.statePath)
    const now = new Date().toISOString()
    legacy.status = 'done'
    legacy.note = '历史数据：整体已标完成'
    // 状态文件要求每个步骤都有一项（校验只禁 done 下出现 running/waiting），
    // 只写两个步骤会让整份状态变非法、概览根本不载入，测不到「历史 done+failed 不弹决定」。
    legacy.nodes = {
      scan: { status: 'done', round: 1, finishedAt: now },
      review: { status: 'failed', round: 1, finishedAt: now, error: '历史遗留失败' },
      fix: { status: 'pending' },
      report: { status: 'pending' },
      done: { status: 'pending' },
    }
    delete legacy.next
    await writeFile(historyInstance.statePath, stringify(legacy))
  }
  {
    const legacyCursor = runCursor(docMain, await stateOf(historyInstance.statePath))
    check(
      legacyCursor.pendingDecisions.length === 0,
      `历史 done+failed：不应有 pendingDecisions（实得 ${JSON.stringify(legacyCursor.pendingDecisions)}）`,
    )
  }

  // 5) 已 cancelled：stop 后各种写入都必须被拒（R-2）。
  cancelInstance = await newInstance('cancel', NAME, docMain)
  await seedFail(cancelInstance, {
    review: { status: 'failed', error: '审查失败：要叫停' },
  })
  must(
    await runs.decide(cancelInstance.id, cancelInstance.owner, {
      node: 'review',
      round: 1,
      choice: 'stop',
    }),
    '直调 stop 生成 cancelled 实例',
  )
  {
    const cancelState = await stateOf(cancelInstance.statePath)
    check(cancelState.status === 'cancelled', '直调 stop 后整体 cancelled')
    const blockedStatus = await runs.state(cancelInstance.id, sessionRef(cancelInstance.owner), {
      status: 'running',
    })
    check(
      blockedStatus.ok === false,
      `cancelled 后不能改整体状态（实得 ${JSON.stringify(blockedStatus).slice(0, 160)}）`,
    )
    const blockedStart = await runs.state(cancelInstance.id, sessionRef(cancelInstance.owner), {
      nodes: { report: { status: 'running' } },
    })
    check(
      blockedStart.ok === false,
      `cancelled 后不能开始新步骤（实得 ${JSON.stringify(blockedStart).slice(0, 160)}）`,
    )
    const blockedDone = await runs.state(cancelInstance.id, sessionRef(cancelInstance.owner), {
      nodes: { report: { status: 'done' } },
    })
    check(
      blockedDone.ok === false,
      `cancelled 后不能把 pending 步骤标 done（实得 ${JSON.stringify(blockedDone).slice(0, 160)}）`,
    )
    const after = await stateOf(cancelInstance.statePath)
    check(
      after.status === 'cancelled' &&
        after.nodes.report?.status !== 'running' &&
        after.nodes.report?.status !== 'done',
      'cancelled 写入被拒后状态文件未被改动',
    )
  }

  // 6) 通知的诚实边界：
  //    a) 宿主里没有 live agent 的会话（默认 owner 是 e2e 假会话）：决定落盘 + 暂存 pendingNotice，
  //       等该会话下次工具调用才带出，插件不创建/恢复会话；
  //    b) shots 会话可能注册着 live agent（不能假设空闲=未注册）：按 notified 的实际结果核对
  //       状态与暂存是否一致，不断言它一定是 false，也不断言 mock 请求数不变。
  liveInstance = await newInstance('live', NAME, docMain, env.sessionId)
  {
    const noAgent = await newInstance('pending', NAME, docMain)
    await seedFail(noAgent, {
      review: { status: 'failed', error: '审查失败：无 live agent 会话' },
    })
    // `rpc()` 直接返回端点的成功值（失败会抛错），不是 `{ok, result}`，不要再包 `must()`。
    const decided = await rpc('run/decide', {
      id: noAgent.id,
      session: noAgent.owner,
      decision: { node: 'review', round: 1, choice: 'retry' },
    })
    check(decided?.replayed !== true, '无 live agent：首次决策不是 replay')
    check(
      decided?.notified === false,
      `无 live agent：notified=false（实得 ${String(decided?.notified)}）`,
    )
    check(
      decided?.noticeTo === noAgent.owner,
      `无 live agent：决定记下未送达目标 ${String(noAgent.owner)}（noticeTo=${String(decided?.noticeTo)}）`,
    )
    const index = JSON.parse(await readFile(join(DATA, 'instances.json'), 'utf8'))
    const record = index.instances.find((item) => item.id === noAgent.id)
    const pending = Array.isArray(record?.pendingNotices) ? record.pendingNotices : []
    const pendingEntry = pending.find((item) => item?.to === noAgent.owner)
    check(
      typeof pendingEntry?.text === 'string' && pendingEntry.text.includes('重试'),
      `无 live agent：决策留在 pendingNotices（目标 ${String(pendingEntry?.to)}，${JSON.stringify(pendingEntry?.text)?.slice(0, 120)}）`,
    )
    check(record?.pendingNotice === undefined, '无 live agent：不再写旧字符串 pendingNotice')
    const noAgentState = await stateOf(noAgent.statePath)
    check(
      noAgentState.nodes.review.status === 'pending' && noAgentState.status === 'running',
      '无 live agent 看板 retry 生效：review → pending，整体 running',
    )
  }
  await seedFail(liveInstance, {
    review: { status: 'failed', error: '审查失败：live 会话' },
  })
  {
    const before = env.mock.requests.length
    const decided = await rpc('run/decide', {
      id: liveInstance.id,
      session: env.sessionId,
      decision: { node: 'review', round: 1, choice: 'retry' },
    })
    check(decided?.replayed !== true, 'live 会话：首次决策不是 replay')
    await sleep(500)
    const index = JSON.parse(await readFile(join(DATA, 'instances.json'), 'utf8'))
    const record = index.instances.find((item) => item.id === liveInstance.id)
    const pending = Array.isArray(record?.pendingNotices) ? record.pendingNotices : []
    const notice = pending.find((item) => item?.to === env.sessionId)?.text
    console.log(
      `  live 会话 notify：notified=${String(decided?.notified)}，noticeTo=${String(decided?.noticeTo)}，pendingNotices=${typeof notice === 'string' ? '有' : '无'}，mock 请求 ${before} → ${env.mock.requests.length}`,
    )
    if (decided?.notified === true) {
      check(
        decided?.noticeTo === undefined,
        `notified=true：决定已交给 live agent，不再记未送达目标（noticeTo=${String(decided?.noticeTo)}）`,
      )
      check(
        !(typeof notice === 'string' && notice.includes('重试')),
        'notified=true：决定已交给 live agent，不再同时写入 pendingNotices',
      )
    } else {
      check(
        decided?.notified === false,
        `live 会话 notified 为 false（实得 ${String(decided?.notified)}）`,
      )
      check(
        decided?.noticeTo === env.sessionId,
        `notified=false：未送达目标仍是该会话 ${env.sessionId}（noticeTo=${String(decided?.noticeTo)}）`,
      )
      check(
        typeof notice === 'string' && notice.includes('重试'),
        `notified=false：未送达的决策留在 pendingNotices（${JSON.stringify(notice)?.slice(0, 120)}）`,
      )
    }
    const liveState = await stateOf(liveInstance.statePath)
    check(
      liveState.nodes.review.status === 'pending' && liveState.status === 'running',
      'live 会话看板 retry 生效：review → pending，整体 running',
    )
  }

  // 6b) live owner 实例：owner 就是 shots 会话（有 live agent），留给 UI 用真实鼠标点击。
  liveClickInstance = await newInstance('live-click', NAME, docMain, env.sessionId)
  await seedFail(liveClickInstance, {
    review: { status: 'failed', error: '审查失败：live owner 点击' },
  })
  liveScript.targetId = liveClickInstance.id

  // 6c) 同为 live owner 的实例：留给真实鼠标点击 stop（通知正文边界 + 取消后不复活）。
  liveStopInstance = await newInstance('live-stop', NAME, docMain, env.sessionId)
  await seedFail(liveStopInstance, {
    review: { status: 'failed', error: '审查失败：live owner 停止' },
  })
  liveStopScript.targetId = liveStopInstance.id

  // 7) 再看双失败未处理时，直接重复/冲突决策的返回。
  {
    const replay = await rpc('run/decide', {
      id: multiInstance.id,
      session: multiInstance.owner,
      decision: { node: 'review', round: 1, choice: 'retry' },
    })
    check(replay?.replayed !== true, '多失败 review retry 首次不是 replay')
    const replayAgain = await rpc('run/decide', {
      id: multiInstance.id,
      session: multiInstance.owner,
      decision: { node: 'review', round: 1, choice: 'retry' },
    })
    check(replayAgain?.replayed === true, '同 choice 重放返回 replayed:true')
    let conflict = false
    try {
      await rpc('run/decide', {
        id: multiInstance.id,
        session: multiInstance.owner,
        decision: { node: 'review', round: 1, choice: 'stop' },
      })
    } catch (error) {
      conflict = /conflict/.test(String(error))
    }
    check(conflict, '同轮不同 choice 返回 conflict')
    const after = await stateOf(multiInstance.statePath)
    check(
      decisionEntry(after, 'review', 1).length === 1,
      '重放不追加流水：review 第 1 轮只有 1 条 decision',
    )
    // 这个实例的 fix 还挂着失败，不收尾的话它会一直在全局提示里出现，污染后面的历史实例断言。
    must(
      await runs.decide(multiInstance.id, multiInstance.owner, {
        node: 'fix',
        round: 1,
        choice: 'retry',
      }),
      '收尾：step 7 实例的 fix 也 retry，清掉残留待决定',
    )
  }

  // 8) 补一个双失败实例给 UI 用（上面那个 review 已经被直调决定）。
  multiInstance = await newInstance('multi-ui', NAME, docMain)
  await seedFail(multiInstance, {
    review: { status: 'failed', error: '审查失败：UI 多失败' },
    fix: { status: 'failed', error: '修复失败：UI 多失败' },
  })

  // 9) 全局提示用例：先留成普通的 pending 实例；等 UI 打开后再从外部写失败状态，
  // 验证 App 级提示是「主动发现」的，而不是打开页面时就已经挂着。
  globalInstance = await newInstance('global', COND_NAME, docCond)

  // 10) 关闭右栏后触发失败 + focus 立刻刷新的用例。
  focusInstance = await newInstance('focus', NAME, docMain)

  // ── 隔离 Chrome + 页面 ──
  const cdpPort = await freePort()
  chrome = launchChrome(cdpPort)
  await waitDevtools(cdpPort)
  page = await openPage(`http://127.0.0.1:${cdpPort}`)
  await page.send('Network.enable')
  await installShotsCookie(page, env.base, env.cookie)

  await bootToCanvas(page, NAME, { width: 1600, height: 1000, sessionTitle: env.title })
  {
    const origin = await page.evaluate(`location.origin`)
    check(origin === env.base, `页面源是本次临时实例（${origin}）`)
    check(origin !== 'http://127.0.0.1:64588', '页面不在现有 GUI 源上')
  }

  /* ── A. Overview：continue / retry / stop 三按钮 ── */
  await openInstance(page, continueInstance.id)
  await waitOverview(page, 'continue 实例')
  {
    const showed = await waitCards(page, 'review')
    check(showed, 'Overview 出现 review 失败决策卡')
    const cards = await overviewCards(page)
    const item = cards.find((card) => card.node === 'review')
    check(
      JSON.stringify(item?.choices) === JSON.stringify(['continue', 'retry', 'stop']),
      `有失败边/通过边/无条件边的步骤应给三按钮（实得 ${JSON.stringify(item?.choices)}）`,
    )
    check(
      (await page.evaluate(`document.body.innerText.includes('审查失败：断言 1 不成立')`)) === true,
      '决策卡显示 error 摘要',
    )
    await screenshot(page, `decisions-${STAMP}-01-overview.png`)
  }
  check(await clickOverview(page, 'review', 'continue'), '点击 continue')
  {
    const state = await waitState(
      continueInstance.statePath,
      'continue 生效',
      (value) => decisionEntry(value, 'review', 1).length === 1,
    )
    const entry = decisionEntry(state, 'review', 1)[0]
    check(entry?.choice === 'continue' && entry?.by === 'user', '流水记录 choice=continue、by=user')
    check(
      state.nodes.review.status === 'failed' &&
        state.nodes.review.error === '审查失败：断言 1 不成立',
      'continue：失败步骤保持 failed、error 保留',
    )
    check(state.status === 'running', 'continue：整体从 waiting → running')
    const cursor = runCursor(docMain, state)
    check(
      cursor.next.some((step) => step.node === 'done'),
      `continue：只沿无条件出边到 done（next=${JSON.stringify(cursor.next)}）`,
    )
    check(
      !cursor.next.some((step) => step.node === 'review' || step.node === 'report'),
      `continue：不重跑 review、不猜 pass 条件边（next=${JSON.stringify(cursor.next)}）`,
    )
    check(await waitNoCards(page, 'review'), 'continue：卡片从 Overview 消失')
  }

  /* ── B. 终点步骤：只能 retry / stop；直调 continue 被拒 ── */
  await openInstance(page, terminalInstance.id)
  await waitOverview(page, '终点实例')
  {
    const showed = await waitCards(page, 'cond')
    check(showed, '终点步骤失败：Overview 出现决策卡')
    const cards = await overviewCards(page)
    const item = cards.find((card) => card.node === 'cond')
    check(
      JSON.stringify(item?.choices) === JSON.stringify(['retry', 'stop']),
      `终点步骤没有 continue 选项（实得 ${JSON.stringify(item?.choices)}）`,
    )
    if (item?.choices?.includes('continue') === true) {
      skip('终点步骤仍暴露 continue，跳过直接调用的拒绝检查（先修 UI 闸门）')
    } else {
      const rejected = await runs.decide(terminalInstance.id, terminalInstance.owner, {
        node: 'cond',
        round: 1,
        choice: 'continue',
      })
      check(
        rejected.ok === false,
        `直调 continue 也应被拒（实得 ${JSON.stringify(rejected).slice(0, 160)}）`,
      )
    }
    if (await clickOverview(page, 'cond', 'retry')) {
      const state = await waitState(
        terminalInstance.statePath,
        '终点 retry 生效',
        (value) => decisionEntry(value, 'cond', 1).length === 1,
      )
      check(
        state.nodes.cond.status === 'pending' &&
          decisionEntry(state, 'cond', 1)[0]?.choice === 'retry',
        '终点 retry：cond → pending，流水记录 decision',
      )
      const cursor = runCursor(docCond, state)
      check(
        cursor.next.some((step) => step.node === 'cond'),
        `终点 retry 后可重新执行（next=${JSON.stringify(cursor.next)}）`,
      )
      check(await waitNoCards(page, 'cond'), '终点 retry：卡片从 Overview 消失')
    } else {
      check(false, '终点 retry：找不到 retry 按钮')
    }
  }

  /* ── C. 双失败 + stop：整体取消、卡片清空 ── */
  await openInstance(page, multiInstance.id)
  await waitOverview(page, '多失败实例')
  {
    check(
      (await waitCards(page, 'review')) && (await waitCards(page, 'fix')),
      '双失败：两张决策卡同时可达',
    )
    const cards = await overviewCards(page)
    check(
      cards.filter((card) => card.node === 'review' || card.node === 'fix').length === 2,
      `双失败：Overview 逐项列出（实际 ${JSON.stringify(cards.map((card) => card.node))}）`,
    )
    await screenshot(page, `decisions-${STAMP}-02-multi.png`)
  }
  check(await clickOverview(page, 'review', 'stop'), '双失败：点击 review 的 stop')
  {
    const state = await waitState(
      multiInstance.statePath,
      'stop 生效',
      (value) => value.status === 'cancelled',
    )
    check(decisionEntry(state, 'review', 1)[0]?.choice === 'stop', '流水记录 choice=stop')
    const cursor = runCursor(docMain, state)
    check(
      cursor.pendingDecisions.length === 0 && cursor.next.length === 0,
      `cancelled 后不再有 pendingDecisions/next（实得 pending=${cursor.pendingDecisions.length}, next=${JSON.stringify(cursor.next)}）`,
    )
    const noReview = await waitNoCards(page, 'review')
    const noFix = await waitNoCards(page, 'fix')
    check(noReview && noFix, 'cancelled 后两张决策卡都消失')
    const blocked = await runs.state(multiInstance.id, sessionRef(multiInstance.owner), {
      status: 'running',
    })
    check(blocked.ok === false, 'cancelled 后 stop 实例不能再被改回 running')
  }

  /* ── D. 历史 done+failed：不弹决定、不挡流程 ── */
  await openInstance(page, historyInstance.id)
  await waitOverview(page, '历史实例')
  await sleep(1200)
  {
    const cards = await overviewCards(page)
    check(
      cards.length === 0,
      `历史 done+failed：Overview 不出决策卡（实得 ${JSON.stringify(cards)}）`,
    )
    const state = await stateOf(historyInstance.statePath)
    check(
      runCursor(docMain, state).pendingDecisions.length === 0,
      '历史 done+failed：runCursor 不报 pendingDecisions',
    )
    const globalShown = await page.evaluate(
      `document.querySelectorAll('[data-testid="wl-run-global-decision"][data-instance=${JSON.stringify(historyInstance.id)}]').length === 0`,
    )
    check(globalShown === true, '历史 done+failed：也没有全局待决定提示')
  }

  /* ── E. 非总览视图（选中节点）+ 全局提示 → 提示内点击生效 ── */
  await openInstance(page, continueInstance.id)
  await waitOverview(page, '全局提示准备')
  {
    const point = await centerOf(page, '.react-flow__node[data-id="review"]')
    await mouseClick(page, point)
    const selected = await waitFor(
      page,
      `document.querySelector('[data-testid="wl-run-node-status"]') !== null`,
      { timeoutMs: 10000 },
    ).then(
      () => true,
      () => false,
    )
    check(selected, '已选中 review 节点（右栏显示步骤详情，不是总览）')
    const overviewGone = await page.evaluate(
      `document.querySelector('[data-testid="wl-run-note"]') === null`,
    )
    check(overviewGone === true, '选中节点后 Overview 不再渲染')
  }
  {
    // 从外部（测试进程）触发另一条实例上的失败：App 级提示应自动出现。
    must(
      await runs.state(globalInstance.id, sessionRef(globalInstance.owner), {
        status: 'running',
        nodes: {
          scan: { status: 'done' },
          review: { status: 'failed', error: '全局提示：审查失败' },
        },
      }),
      '触发全局提示实例 review 失败',
    )
    const shown = await waitGlobal(page, globalInstance.id, 'review', 8000)
    check(shown, '非总览视图：全局提示自动出现')
    if (shown) {
      const info = await page.evaluate(`(() => {
        const card = document.querySelector(${JSON.stringify(globalCardSel(globalInstance.id, 'review'))});
        return {
          text: card.textContent,
          choices: [...card.querySelectorAll('[data-testid="wl-run-decide"]')].map((b) => b.dataset.choice),
          instance: card.dataset.instance,
          round: card.dataset.round,
        }
      })()`)
      check(String(info.text).includes('全局提示：审查失败'), '全局提示含 error 摘要')
      check(
        JSON.stringify(info.choices) === JSON.stringify(['continue', 'retry', 'stop']),
        `全局提示复用三选项按钮（实得 ${JSON.stringify(info.choices)}）`,
      )
      check(info.round === '1', `全局提示带 round 信息（data-round=${info.round}）`)
      await screenshot(page, `decisions-${STAMP}-03-global.png`)
    }
    const clicked = await clickGlobal(page, globalInstance.id, 'review', 'continue')
    check(clicked, '全局提示内点击 continue')
    if (clicked) {
      const state = await waitState(
        globalInstance.statePath,
        '全局提示 continue 生效',
        (value) => decisionEntry(value, 'review', 1).length === 1,
      )
      check(
        decisionEntry(state, 'review', 1)[0]?.choice === 'continue' &&
          state.nodes.review.status === 'failed' &&
          state.status === 'running',
        '全局提示 continue 生效（review 保持 failed、整体 running）',
      )
      check(await waitGlobalGone(page, globalInstance.id, 'review'), '决定后全局提示消失')
    }
  }

  /* ── G. live owner：真实鼠标点 Overview 按钮 → 通知进 live 会话 → 假模型调工具推进状态 ── */
  {
    await openInstance(page, liveClickInstance.id)
    const overview = await waitOverview(page, 'live owner 实例')
    check(overview, 'live owner：打开实例概览')
    const showed = await waitCards(page, 'review')
    check(showed, 'live owner：Overview 出现 review 失败决策卡')
    const ownCard = await waitFor(
      page,
      `document.querySelector(${JSON.stringify(cardSel('review'))})?.textContent?.includes('审查失败：live owner 点击') === true`,
      { timeoutMs: 15000 },
    ).then(
      () => true,
      () => false,
    )
    check(ownCard, 'live owner：Overview 决策卡属于该实例（error 摘要匹配）')
    if (showed && ownCard) {
      const choices = await page.evaluate(
        `[...document.querySelector(${JSON.stringify(cardSel('review'))}).querySelectorAll('[data-testid="wl-run-decide"]')].map((b) => b.dataset.choice)`,
      )
      check(
        JSON.stringify(choices) === JSON.stringify(['continue', 'retry', 'stop']),
        `live owner 决策卡三选项（实得 ${JSON.stringify(choices)}）`,
      )
      const before = env.mock.requests.length
      const selector = `${cardSel('review')} [data-testid="wl-run-decide"][data-choice="retry"]`
      const point = await visibleButtonPoint(page, selector)
      check(
        point.ok === true,
        `live owner：retry 按钮可见、命中测试通过（x=${point.x}, y=${point.y}, hit=${String(point.hit)}）`,
      )
      if (point.ok === true) {
        await mouseClick(page, { x: point.x, y: point.y })
        const decided = await waitState(
          liveClickInstance.statePath,
          'live owner 真实点击后决定落盘',
          (value) => decisionEntry(value, 'review', 1).length === 1,
        )
        const first = decisionEntry(decided, 'review', 1)[0]
        check(
          first?.choice === 'retry' && first?.by === 'user',
          `live owner：真实点击写入决定（choice=${String(first?.choice)}, by=${String(first?.by)}）`,
        )
        // 假模型：resume → state(review running) → state(review done) → 收尾；状态文件被真正推进。
        const progressed = await waitState(
          liveClickInstance.statePath,
          'live owner 假模型用工具把 review 推进到 done',
          (value) => value.nodes?.review?.status === 'done',
          30000,
        )
        check(
          progressed.nodes.review.summary === '按用户决定继续执行（E2E 假模型）',
          `live owner：review 完成摘要来自模型的 state 工具调用（${JSON.stringify(progressed.nodes.review.summary)}）`,
        )
        const log = progressed.log ?? []
        const decisionAt = log.findIndex(
          (entry) => entry.event === 'decision' && entry.node === 'review' && entry.round === 1,
        )
        check(
          decisionAt >= 0 &&
            log.some((entry, index) => index > decisionAt && entry.event === 'resume'),
          'live owner：决定落盘之后出现模型 resume 流水',
        )
        // 等假模型把最后一条收尾请求也发完，再从请求记录里核对通知与工具调用。
        for (let i = 0; i < 80 && liveScript.phase < 4; i += 1) await sleep(250)
        // 通知正文：点击后发给 live 会话的模型请求里带着这条通知（步骤、轮次、决定文字）。
        const requests = env.mock.requests.slice(before)
        const userTexts = requests.flatMap((request) =>
          (request.body?.messages ?? [])
            .filter((message) => message.role === 'user')
            .map((message) => messageText(message.content)),
        )
        const noticeText = userTexts.find(
          (text) =>
            text.includes(`实例 ${liveClickInstance.id} · 工作流`) &&
            text.includes(LIVE_NOTICE_TITLE),
        )
        check(
          typeof noticeText === 'string' &&
            noticeText.includes('步骤 review 第 1 轮失败 → 重试') &&
            noticeText.includes('按用户的选择接着做'),
          `live owner：通知正文进入 live 会话的模型请求并含决定（${JSON.stringify(noticeText)?.slice(0, 140)}）`,
        )
        const lastRequest = requests[requests.length - 1]
        const toolCalls = (lastRequest?.body?.messages ?? []).flatMap((message) =>
          (message.tool_calls ?? []).map((item) => ({
            name: item?.function?.name,
            args: String(item?.function?.arguments ?? ''),
          })),
        )
        const invoked = toolCalls.filter((item) => item.name === LIVE_TOOL)
        check(
          invoked.some((item) => item.args.includes('"resume"')) &&
            invoked.some((item) => item.args.includes('"running"')) &&
            invoked.some((item) => item.args.includes('"done"')),
          `live owner：模型发出 workflow_lite resume / state(running) / state(done)（${JSON.stringify(invoked.map((item) => item.args))}）`,
        )
        check(
          liveScript.phase >= 3,
          `live owner：脚本化假模型走到 state(done)（phase=${String(liveScript.phase)}）`,
        )
      }
    }
  }

  /* ── H. live owner 真实点击 stop：通知正文说清“不中止在途”，取消后不被收尾消息复活 ── */
  {
    await openInstance(page, liveStopInstance.id)
    const overview = await waitOverview(page, 'live stop 实例')
    check(overview, 'live stop：打开实例概览')
    const showed = await waitCards(page, 'review')
    check(showed, 'live stop：Overview 出现 review 失败决策卡')
    const ownCard = await waitFor(
      page,
      `document.querySelector(${JSON.stringify(cardSel('review'))})?.textContent?.includes('审查失败：live owner 停止') === true`,
      { timeoutMs: 15000 },
    ).then(
      () => true,
      () => false,
    )
    check(ownCard, 'live stop：Overview 决策卡属于该实例（error 摘要匹配）')
    if (showed && ownCard) {
      const before = env.mock.requests.length
      const selector = `${cardSel('review')} [data-testid="wl-run-decide"][data-choice="stop"]`
      const point = await visibleButtonPoint(page, selector)
      check(
        point.ok === true,
        `live stop：stop 按钮可见、命中测试通过（x=${point.x}, y=${point.y}, hit=${String(point.hit)}）`,
      )
      if (point.ok === true) {
        await mouseClick(page, { x: point.x, y: point.y })
        const decided = await waitState(
          liveStopInstance.statePath,
          'live stop 真实点击后决定落盘',
          (value) => decisionEntry(value, 'review', 1).length === 1,
        )
        const first = decisionEntry(decided, 'review', 1)[0]
        check(
          first?.choice === 'stop' && first?.by === 'user',
          `live stop：真实点击写入 stop 决定（choice=${String(first?.choice)}, by=${String(first?.by)}）`,
        )
        check(decided.status === 'cancelled', 'live stop：点击后整体 cancelled')
        // 通知送达 live 会话后，假模型只回一条收尾文本（不再调用工具改写状态）。
        for (let i = 0; i < 60 && liveStopScript.phase === 0; i += 1) await sleep(250)
        check(
          liveStopScript.phase === 1,
          `live stop：通知送进 live 会话的模型请求并触发收尾（phase=${String(liveStopScript.phase)}）`,
        )
        await sleep(700)
        const requests = env.mock.requests.slice(before)
        const userTexts = requests.flatMap((request) =>
          (request.body?.messages ?? [])
            .filter((message) => message.role === 'user')
            .map((message) => messageText(message.content)),
        )
        const noticeText = userTexts.find(
          (text) =>
            text.includes(`实例 ${liveStopInstance.id} · 工作流`) &&
            text.includes(LIVE_NOTICE_TITLE),
        )
        check(
          typeof noticeText === 'string' &&
            noticeText.includes('步骤 review 第 1 轮失败 → 停止') &&
            noticeText.includes('不会中止已经派发的子代理、工具调用或外部进程'),
          `live stop：通知正文含停止决定与“不中止在途”的边界（${JSON.stringify(noticeText)?.slice(0, 160)}）`,
        )
        const after = await stateOf(liveStopInstance.statePath)
        check(after.status === 'cancelled', 'live stop：模型收到停止通知后整体仍为 cancelled')
        check(
          await waitGlobalGone(page, liveStopInstance.id, 'review'),
          'live stop：全局提示已消失',
        )
      }
    }
  }

  /* ── F. 右栏关闭时全局提示 + focus 立即刷新 ──
   * 先让页面自认 hidden：周期轮询被跳过，再触发失败，证明卡片只能由 focus 立刻带出，而不是 2.5s 轮询。 */
  {
    await page.evaluate(`document.querySelector('[data-testid="wl-run-panel-close"]')?.click()`)
    const closed = await waitFor(
      page,
      `document.querySelector('[data-testid="wl-run-panel"]') === null`,
      { timeoutMs: 10000 },
    ).then(
      () => true,
      () => false,
    )
    check(closed, '右栏已关闭')
    await page.evaluate(
      `Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); true`,
    )
    await sleep(3000)
    const hiddenBefore = await page.evaluate(visibleGlobal(focusInstance.id, 'review')).then(
      (value) => value === true,
      () => false,
    )
    check(!hiddenBefore, 'visibility=hidden：失败写入前不出现全局提示')
    must(
      await runs.state(focusInstance.id, sessionRef(focusInstance.owner), {
        status: 'running',
        nodes: {
          scan: { status: 'done' },
          review: { status: 'failed', error: '焦点刷新：审查失败' },
        },
      }),
      '触发右栏关闭时的失败',
    )
    await sleep(3000)
    const hiddenAfter = await page.evaluate(visibleGlobal(focusInstance.id, 'review')).then(
      (value) => value === true,
      () => false,
    )
    check(!hiddenAfter, 'visibility=hidden：失败写入后等超过一个轮询周期仍不出现（确认轮询被抑制）')
    const focusAt = Date.now()
    await page.evaluate(`window.dispatchEvent(new Event('focus')); true`)
    const shown = await waitGlobal(page, focusInstance.id, 'review', 1800)
    const elapsed = Date.now() - focusAt
    check(shown && elapsed < 2500, `右栏关闭 + focus：${elapsed}ms（<2.5s 轮询周期）出现全局提示`)
    if (shown) {
      await screenshot(page, `decisions-${STAMP}-04-global-closed-panel.png`)
      const clicked = await clickGlobal(page, focusInstance.id, 'review', 'stop')
      check(clicked, '右栏关闭时从全局提示点击 stop')
      if (clicked) {
        const state = await waitState(
          focusInstance.statePath,
          '焦点刷新 stop 生效',
          (value) => value.status === 'cancelled',
        )
        check(state.status === 'cancelled', '全局提示 stop 生效（整体 cancelled）')
        check(await waitGlobalGone(page, focusInstance.id, 'review'), 'stop 后全局提示消失')
      }
    }
    await page.evaluate(
      `delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); true`,
    )
  }

  if (page.errors.length > 0) {
    console.log(
      `  页面控制台错误（${page.errors.length}）：${JSON.stringify(page.errors.slice(0, 5))}`,
    )
  }
  await screenshot(page, `decisions-${STAMP}-05-final.png`)

  runOk = failures === 0
  if (runOk) console.log(`\n全部通过（${step} 项）`)
  else console.error(`\n有 ${failures} 项未通过（共 ${step} 项）`)
} catch (error) {
  failures += 1
  console.error(
    `\nE2E 运行中断：${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  )
  console.error(`保留现场：${RUN_ROOT}`)
} finally {
  await cleanup()
  if (failures > 0) process.exitCode = 1
  console.log(`临时根：${RUN_ROOT}${runOk ? '（已删除）' : '（失败，保留 data/workspace/截图）'}`)
}

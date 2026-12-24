/**
 * 画布 `run/decide` 路由：入参校验、通知语义、幂等重放与并发送达。
 */

import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { dispatchRun } from '../../src/host/rpc/run.ts'
import type { RpcDeps, RpcResult } from '../../src/host/rpc/shared.ts'
import { RunService } from '../../src/host/runs/service.ts'
import {
  createRepository,
  type Repository,
  reportProblems,
} from '../../src/host/store/repository.ts'
import type { WorkflowLiteArgs } from '../../src/host/tool/args.ts'
import { createWorkflowLiteHandler, type ToolExecView } from '../../src/host/tool/tool.ts'
import { validateDocument } from '../../src/shared/validate.ts'

let dataDir: string
let workspace: string
let repository: Repository
let runs: RunService
let deps: RpcDeps
let notified: { session: string; text: string; summary: string }[]
let deliver: boolean
let run: (args: WorkflowLiteArgs, exec?: ToolExecView) => Promise<JsonValue>

function exec(session: string): ToolExecView {
  return { agent: { session: { header: { id: session, cwd: workspace } } } }
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function unwrap(result: RpcResult<unknown>): Record<string, unknown> {
  if (!result.ok) throw new Error(`rpc failed: ${result.error.code} ${result.error.message}`)
  return record(result.value)
}

function errorOf(result: RpcResult<unknown>): { code: string; message: string } | undefined {
  return result.ok ? undefined : result.error
}

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'workflow-lite-rpc-run-'))
  workspace = join(dataDir, 'ws')
  await mkdir(workspace)
  repository = createRepository({
    dataDir,
    validate: (document, workflow) =>
      reportProblems(validateDocument(document, { workflowName: workflow, maxNodes: 200 })),
  })
  await repository.ensureLayout()
  notified = []
  deliver = true
  runs = new RunService({
    dataDir: () => dataDir,
    validate: (document, workflow) =>
      reportProblems(validateDocument(document, { workflowName: workflow, maxNodes: 200 })),
    notify: async (session, text, summary) => {
      if (!deliver) return false
      notified.push({ session, text, summary })
      return true
    },
  })
  run = createWorkflowLiteHandler({
    repository,
    dataDir: () => dataDir,
    maxResultBytes: () => 262_144,
    runs,
  })
  deps = { runs } as unknown as RpcDeps
  await run({ action: 'create', workflow: 'cr' })
  await run({ action: 'configure', workflow: 'cr', run_state: false })
  for (const id of ['scan', 'review', 'fix', 'report']) {
    await run({
      action: 'write_node',
      workflow: 'cr',
      node: id,
      content: `做 ${id}`,
      no_output: true,
    })
  }
  await run({ action: 'connect', workflow: 'cr', source: 'scan', target: 'review' })
  await run({ action: 'connect', workflow: 'cr', source: 'review', target: 'report', when: 'pass' })
  await run({ action: 'connect', workflow: 'cr', source: 'review', target: 'fix', when: 'fail' })
  await run({ action: 'connect', workflow: 'cr', source: 'fix', target: 'review' })
})

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true })
})

async function failedReview(): Promise<{ id: string; statePath: string }> {
  await run({ action: 'configure', workflow: 'cr', run_state: true })
  const compiled = record(
    await run({ action: 'compile', workflow: 'cr', goal: '审一遍' }, exec('s1')),
  )
  const id = String(compiled.instance)
  const statePath = String(
    (await runs.list(undefined, true)).find((item) => item.id === id)?.statePath,
  )
  await run(
    {
      action: 'state',
      instance: id,
      status: 'running',
      nodes: [
        { id: 'scan', status: 'done' },
        { id: 'review', status: 'running' },
      ],
    },
    exec('s1'),
  )
  await run(
    {
      action: 'state',
      instance: id,
      nodes: [{ id: 'review', status: 'failed', error: '测试红' }],
    },
    exec('s1'),
  )
  return { id, statePath }
}

describe('run/decide', () => {
  it('拒绝缺字段、轮次不是正整数和非法选择', async () => {
    const { id } = await failedReview()
    await expect(dispatchRun(deps, 'run/decide', {})).rejects.toThrow('missing id')

    const badRound = await dispatchRun(deps, 'run/decide', {
      id,
      decision: { node: 'review', round: 0, choice: 'retry' },
    })
    expect(errorOf(badRound)?.code).toBe('invalid_args')

    const badChoice = await dispatchRun(deps, 'run/decide', {
      id,
      decision: { node: 'review', round: 1, choice: 'skip' },
    })
    expect(errorOf(badChoice)?.code).toBe('invalid_args')

    const badNode = await dispatchRun(deps, 'run/decide', {
      id,
      decision: { node: 'nope', round: 1, choice: 'retry' },
    })
    expect(errorOf(badNode)?.code).toBe('invalid_args')

    const stale = await dispatchRun(deps, 'run/decide', {
      id,
      decision: { node: 'review', round: 2, choice: 'retry' },
    })
    expect(errorOf(stale)?.code).toBe('conflict')
  })

  it('提交决定落盘并通知；同决定重放不重复写、不重复通知，改选冲突', async () => {
    const { id, statePath } = await failedReview()
    const first = unwrap(
      await dispatchRun(deps, 'run/decide', {
        id,
        session: 's1',
        decision: { node: 'review', round: 1, choice: 'retry', note: '用户：接着往下' },
      }),
    )
    expect(first.notified).toBe(true)
    expect(typeof first.mtime).toBe('number')
    expect(first.replayed).toBeUndefined()
    expect(notified).toHaveLength(1)
    expect(notified[0]?.text).toContain('步骤 review 第 1 轮失败')
    expect(notified[0]?.text).toContain('用户：接着往下')
    expect(record(parse(await readFile(statePath, 'utf8'))).status).toBe('running')
    const viewed = await runs.view(id, 's1')
    expect(viewed.ok).toBe(true)
    if (viewed.ok && !('unchanged' in viewed.result)) {
      expect(viewed.result.issues).toEqual([])
    }

    const before = await readFile(statePath, 'utf8')
    const replay = unwrap(
      await dispatchRun(deps, 'run/decide', {
        id,
        session: 's1',
        decision: { node: 'review', round: 1, choice: 'retry' },
      }),
    )
    expect(replay.replayed).toBe(true)
    expect(replay.notified).toBe(false)
    expect(notified).toHaveLength(1)
    expect(await readFile(statePath, 'utf8')).toBe(before)

    const changed = await dispatchRun(deps, 'run/decide', {
      id,
      session: 's1',
      decision: { node: 'review', round: 1, choice: 'stop' },
    })
    expect(errorOf(changed)?.code).toBe('conflict')
    expect(notified).toHaveLength(1)

    const unavailable = await dispatchRun(deps, 'run/decide', {
      id,
      session: 's1',
      decision: { node: 'review', round: 1, choice: 'continue' },
    })
    expect(errorOf(unavailable)?.code).toBe('conflict')
    expect(notified).toHaveLength(1)
  })

  it('通知送不到时暂存，模型下次取提示时带上；取走后再取为空', async () => {
    deliver = false
    const { id } = await failedReview()
    const result = unwrap(
      await dispatchRun(deps, 'run/decide', {
        id,
        session: 's1',
        decision: { node: 'review', round: 1, choice: 'retry' },
      }),
    )
    expect(result.notified).toBe(false)
    expect(notified).toHaveLength(0)
    const notices = await runs.takeNotices('s1')
    expect(notices).toHaveLength(1)
    expect(String(notices[0])).toContain('步骤 review 第 1 轮失败')
    expect(String(notices[0])).toContain('重试')
    expect(await runs.takeNotices('s1')).toEqual([])
  })

  it('图快照缺失时 fail closed：continue 被拒、状态文件不动；retry 仍可用', async () => {
    await run({ action: 'configure', workflow: 'cr', run_state: true })
    const compiled = record(
      await run({ action: 'compile', workflow: 'cr', goal: '审一遍' }, exec('s1')),
    )
    const id = String(compiled.instance)
    const statePath = String(
      (await runs.list(undefined, true)).find((item) => item.id === id)?.statePath,
    )
    await run(
      {
        action: 'state',
        instance: id,
        status: 'running',
        nodes: [
          { id: 'scan', status: 'done' },
          { id: 'review', status: 'running' },
        ],
      },
      exec('s1'),
    )
    await run(
      {
        action: 'state',
        instance: id,
        nodes: [
          { id: 'review', status: 'done', verdict: 'fail' },
          { id: 'fix', status: 'running' },
        ],
      },
      exec('s1'),
    )
    const failed = record(
      await run(
        {
          action: 'state',
          instance: id,
          nodes: [{ id: 'fix', status: 'failed', error: '改不动' }],
        },
        exec('s1'),
      ),
    )
    expect(failed.pendingDecisions).toEqual([
      { node: 'fix', round: 1, choices: ['continue', 'retry', 'stop'] },
    ])

    await rm(join(dataDir, 'runs', id, 'graph.json'))
    const before = await readFile(statePath, 'utf8')
    const refused = await dispatchRun(deps, 'run/decide', {
      id,
      session: 's1',
      decision: { node: 'fix', round: 1, choice: 'continue' },
    })
    expect(errorOf(refused)?.code).toBe('conflict')
    expect(errorOf(refused)?.message).toContain('图快照缺失')
    expect(errorOf(refused)?.message).toContain('只能选：重试 / 停止')
    expect(notified).toHaveLength(0)
    expect(await readFile(statePath, 'utf8')).toBe(before)

    const retried = unwrap(
      await dispatchRun(deps, 'run/decide', {
        id,
        session: 's1',
        decision: { node: 'fix', round: 1, choice: 'retry' },
      }),
    )
    expect(retried.notified).toBe(true)
    expect(record(parse(await readFile(statePath, 'utf8'))).status).toBe('running')
  })

  it('并发提交同一决定：只通知一次，另一个识别为重放', async () => {
    const { id, statePath } = await failedReview()
    const payload = {
      id,
      session: 's1',
      decision: { node: 'review', round: 1, choice: 'stop' },
    }
    const [left, right] = await Promise.all([
      dispatchRun(deps, 'run/decide', payload),
      dispatchRun(deps, 'run/decide', payload),
    ])
    const results = [unwrap(left), unwrap(right)]
    expect(results.filter((item) => item.replayed === true)).toHaveLength(1)
    expect(results.filter((item) => item.notified === true)).toHaveLength(1)
    expect(notified).toHaveLength(1)
    const state = record(parse(await readFile(statePath, 'utf8')))
    expect(state.status).toBe('cancelled')
    expect(
      (state.log as Record<string, unknown>[]).filter((entry) => entry.event === 'decision'),
    ).toHaveLength(1)
  })
})

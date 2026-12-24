# Plan 001: 步骤失败微停与用户决策闭环 — 技术设计

对应规格：[spec.md](./spec.md)

## 1. 总体思路

把“失败后问用户怎么办”做成**从状态文件推导的纯函数状态机 + 两条等价提交路径 + 三层软约束**：

```text
                      ┌──────────── 共享纯函数（src/shared）────────────┐
 state.yaml ──► runState.log/node  ──►  openFailureDecisions(state)  ──► pendingDecisions
     ▲                                 continuedFailure(state, node)        │
     │                                                                   ▼
     │                                     runCursor(document, state): next / pendingDecisions / blocked
     │                                                                    │
     │                    ┌────────────────────────────────────────────────┤
     │                    ▼                                                ▼
     │       工具路径 state(decision)                         画布路径 RPC run/decide
     │       RunProgress.applyPatch/decide                     RunEdits.decide/decideNow
     │       （带状态写入守卫 :316-388）                        （读盘校验→改状态→记流水→writeFileAtomic）
     │                    │                                                │
     │                    ▼                                                ▼
     │              写 state.yaml（原子）                        写 state.yaml（原子） + tellDecision 通知会话
     │                    │                                     ├成功→notified:true
     │                    │                                     └失败/无目标→pendingNotice，下次工具结果带出
     └────────────────────┴──────────────► state / resume / 进度摘要、notifyChanges
```

关键决策：**决定不另设字段**，而是作为 `log` 里的事件（`event: "decision"` + `node/round/choice`）存在——看状态 + 流水即可重算“谁待决定、决定了什么”，天然跨重启、天然审计，且旧文件无需迁移。

## 2. 数据与推导（shared 层）

### 2.1 类型与常量 — `src/shared/runState.ts`

| 符号 | 行 | 说明 |
|---|---|---|
| `DECISION_CHOICES = ['continue','retry','stop']` | 47 | 唯一合法选项；顺序即按钮顺序 |
| `DECISION_LABELS` | 51 | `continue: 继续`、`retry: 重试`、`stop: 停止`（工具/日志文案）；按钮文案另有 `run.choice.*` |
| `LOG_EVENTS` 增 `'decision'` | ~68 | 流水事件 |
| `RunLogEntry.choice?: DecisionChoice` | 99 | 仅 `decision` 事件可带 |
| `FailureDecision { node, round, choices }` | 128-132 | 待决定项（`choices` 取自 `DECISION_CHOICES`） |
| `openFailureDecisions(state)` | 137 起 | 算法见下 |
| `continuedFailure(state, id)` | 158 起 | 该节点当前轮是否已有 `choice === 'continue'` 的决定 |
| `checkLog` 新校验 | ~511-540 | `decision` 必须带 `node`、`round`、`choice ∈ DECISION_CHOICES`；非 `decision` 带 `choice` 报错；`LOG_KEYS` 增 `choice` |

**`openFailureDecisions(state)` 算法**

```text
decided = { (entry.node, entry.round) | entry.event === 'decision' && node/round 有值 }
pending = []
for (id, node) of Object.entries(state.nodes):
  if node.status !== 'failed' or node.round === undefined: continue
  if (id, node.round) in decided: continue
  pending.push({ node: id, round: node.round, choices: DECISION_CHOICES })
return pending
```

**`continuedFailure(state, id)`**：节点 `failed` 且有 `round`，且 `log` 存在 `event=decision, node=id, round=node.round, choice='continue'` 的行。`retry`/`stop` 不使节点保持“已继续”；`retry` 后节点回 `pending`（新一轮再失败会自然重新待决定）。

### 2.2 游标与阻塞 — `src/shared/runCursor.ts`

- `RunCursor` 增 `pendingDecisions: FailureDecision[]`（:67）。
- :134 `pendingDecisions = state.status === 'cancelled' ? [] : openFailureDecisions(state)`。
- :136 `blocked = state.status === 'cancelled' || pendingDecisions.length > 0`。
- 遍历 `FINISHED = ['done','failed']` 节点（:147-166）：
  - 失败且**未**被 `continue`：只把该节点 `push` 进 `frontier`（使其成为 `last`），不排下游；:149-152；
  - 失败但已 `continue`（`continued`）：其本轮**没有 `verdict`**，`open` 只保留 `when === undefined` 的无条件出边（:157 `matches = when === undefined || (node.status === 'done' && when === node.verdict)`）；按既有规则排下游（循环回边照走）；
  - `:161 if (pinned.length > 0 || blocked) continue` —— blocked 时不把 frontier 展开成 `next`；
  - `:180 if (!blocked) { … }` —— blocked 时 `pinned` 指定与入口/重置步骤都不排 `next`。
- 结果：待决定期间 `next = []`；`cancelled` 时 `next = []`；`pendingDecisions` 在 `cancelled` 时被屏蔽为空。
- 返回对象加 `pendingDecisions`（:238）。

### 2.3 Wire 契约 — `src/shared/wire.ts`、`src/shared/wire/run.ts`

```ts
// shared/wire/run.ts
export interface RunDecideRequest {
  id: string
  session?: string
  decision: { node: string; round: number; choice: DecisionChoice; note?: string }
}
export interface RunDecideResponse {
  notified: boolean
  mtime: number
  replayed?: true
}
```

- `WORKFLOW_LITE_ENDPOINTS` 增 `'run/decide'`；`WorkflowLiteRpcMap` 增 `'run/decide': { args: RunDecideRequest; result: RunDecideResponse }`。

## 3. 提交路径 A：模型工具 `state(decision)`

### 3.1 参数与解析 — `src/host/tool/args.ts`、`src/host/tool/schema.ts`

- `WorkflowLiteArgs` 增 `decision?: DecisionArgs { node?, round?, choice?, note? }`；`statePatchOf` 校验并转成 `StatePatch.decision`（`node` 非空、`choice` 枚举、`round` ≥1 整数、`note` 字符串），错误文案中文明确。
- `schema.ts`：`state` 的 `decision` 参数声明 `{node(required), round?, choice(required, enum), note?}`，`additionalProperties: false`；描述写明“只带 decision 单独提交”与三种语义；工具描述、`state` 的 `status` 描述、`message` 同步提及 `pendingDecisions`。

### 3.2 规则落地 — `src/host/runs/runProgress.ts`

- `StatePatch.decision?: DecisionPatch`；`StateReport` 增 `pendingDecisions?`、`replayed?`（已有 `applied?`、`created?`）。
- `failureNote(pending)`（:106）：`步骤 X（第 N 轮）失败，等用户决定：继续 / 重试 / 停止`，多项用 `、` 连接。
- **`applyPatch` 顺序**（:305 起）：
  1. `decision` 与 `status/note/log/nodes` 同调用 → `invalid_args`（:316-330）；
  2. 无 `decision` 且存在待决定：整体 `status` 改为 `pending/running/done/failed`（非当前值）→ `conflict`；改任何待决定节点状态 → `conflict`；把 `pending/waiting` 的其它节点改 `running` → `conflict`；把 `pending` 节点记 `done` → `conflict`（:337-388）；已在 `running/waiting` 的节点收尾放行；
  3. 整体状态流水（`recordTop`，:391）先于步骤流水；`topChange === 'running'` 时先写（:403）；
  4. 应用节点变更；
  5. 若有 `patch.decision`：调用 `decide(draft, nodes, log, patch.decision, now, applied, recordTop)`（:463-466）；
  6. 自动微停（:469 起）：`pending = openFailureDecisions(draft)`；`pending.length > 0 && draft.status !== 'cancelled'` 且当前 status 不是 `waiting` → 置 `waiting` 并记流水；`note` 为空或等于上次自动失败说明（`autoNote` 跟踪）时写 `failureNote(pending)`；已有自定义 note 保留。

- **`decide`**（:486 起）：
  - 找节点 `id = decision.node`；找不到 → `invalid_args`（`conflict`? 以代码为准：node 不存在按 invalid_args）；取 `round = decision.round ?? currentRound`；
  - 已有 `event=decision,node,round` 流水：同 `choice` → `{ applied: [], replayed: true }`；异 `choice` → `conflict`（文案说明已记成什么、不能改成什么，改主意走改状态）；
  - `draft.status === 'cancelled'` → `conflict`；
  - 节点当前 `status !== 'failed'` 或 `node.round !== round` → `conflict`；
  - 记流水：`{ at, node, event:'decision', round, choice, detail?: note.trim() }`（工具路径无 `by`）；`applied.push('决策：步骤 id 第 N 轮 → 标签')`；
  - 按 `choice` 改状态：
    - `retry`：`node.status='pending'`，删 `finishedAt`、`verdict`、`error`、`summary`、`outputs`（保留 `round`）；
    - `stop`：`draft.status='cancelled'`，删 `draft.note` 与 `draft.next`（若存在）；节点不改；
    - `continue`：节点不改；
  - 再计算 `pending = openFailureDecisions(draft)`：非空 → 整体 `waiting` + `recordTop`/note（同自动微停规则，note 更新为剩余清单）；为空时：有 `waiting` 节点 → 整体 `waiting`；否则若原整体为 `waiting`/`failed`（非 `continue` 后仍……见实现：非 stop、retry/continue 且无 waiting → `running`）→ `recordTop('running')` 并清空 note。
  - 返回 `applied`（或 `replayed`）。
- **状态报告**：`StateReport.pendingDecisions` 仅在非空时出现（:292-294）；`replayed: true` 透传（:303）。
- 校验 → 原子写 → 更新 `statePath`、`keepHistory`、`joinFires` 沿用既有流程（:1650 之前片段 :~245-282）。

> 待决定期间调用 `state` 只读（无 patch）不受守卫限制，照常返回 `pendingDecisions`。

## 4. 提交路径 B：画布 RPC `run/decide`

### 4.1 RPC 入口 — `src/host/rpc/run.ts:152`

`case 'run/decide'`：校验 `args` 形状：`id` 字符串、`decision.node` 非空字符串、`decision.round` ≥1 整数、`choice ∈ DECISION_CHOICES`、`note` 可选字符串、`session` 可选字符串；不合法返回 `invalid_args`；调 `service.decide(id, session, {...})`；返回 `{ notified, mtime, ...(replayed ? { replayed: true } : {}) }`。

### 4.2 服务层 — `src/host/runs/service.ts:227`、`runEdits.ts`

- `RunService.decide(id, session, decision)` → `this.edits.decide(...)`（新增方法）。
- **`RunEdits.decide`**（:129）：`isInstanceId` 校验 → 查记录（不存在 `not_found`）→ `decideNow`（在 core 串行队列内）。
- **`RunEdits.decideNow`**（:143）：
  1. 无 `statePath` 且无状态文件 → `invalid_args`（未启用运行状态）；
  2. 读状态文件：缺失 → `not_found`；YAML 解析失败 → `blocked`（`issues`）；`validateRunState` 不通过 → `blocked`；
  3. 已存在同 `(node, round)` 的 `decision` 流水：同 `choice` → 返回 `{ notified: false, mtime, replayed: true }`（不写盘、不通知）；异 `choice` → `conflict`；
  4. 不存在则校验：`state.status === 'cancelled'` → `conflict`；节点不存在 → `invalid_args`；节点非 `failed` 或 `node.round !== round` → `conflict`；
  5. 追加流水 `{ at, node, event:'decision', round, choice, detail?: note, by:'user' }`；按 `choice` 改状态（`retry` 删失败痕迹、`stop` 置整体 `cancelled` 并删 `note`/`next`，`continue` 仅因 `openFailureDecisions` 变化体现）；更新 `updatedAt`；
  6. `validateRunState` 通过后 `writeFileAtomic(statePath, text)`；写失败 → `io_error`，不落盘；
  7. 通知：`tellDecision(record, session, decision, logEntry)`（`record.session ?? session` 为目标）：
     - 有目标 → 尝试投递通知（会话通知队列）；成功 → `notified: true`；
     - 投递失败或 `notify` 显式关闭或 throw → 文本写入 store 的该会话 `pendingNotice`（`takeNotices` 时带出）→ `notified: false`；
  8. 返回 `{ notified, mtime }`。
- 通知文本（`tellDecision` 构造，见 `runEdits.ts`）：包含实例 id / 工作流、步骤 `id` 与标题、第 N 轮、选项中文文案、说明（有则）、`继续/重试` → “按状态/ resume 接着做”指引、`停止` → “整体已停止，不要再继续或重试”指引。
- **已知差异（G-1）**：`decideNow` 不调用 `recordTop`，不写整体状态流水条目；`by: 'user'` 仅画布路径。状态、节点字段、待决定推导、`next` 与工具路径一致。

## 5. 通知、恢复与唤醒

- **通知暂存**：`RunService.takeNotices(session)`（:233）读取 `edits` 的 store 中该会话待发文本并清空；宿主在每次工具结果里附加（既有机制），因此 `notified: false` 时模型下次调用就能看到。
- **进度/恢复**：`src/host/runs/prompts.ts`
  - `cursorHint`（:117-124）：无 `next`/无 running/waiting 且**无待决定** 时才给“没步骤可做”提示；有待决定时追加 `等用户决定失败怎么办（继续 / 重试 / 停止）：<node>（第 N 轮）…`（:130-133）。
  - `progressReport`（:170-191）：`blocked = cursor.pendingDecisions.length > 0 || read.state.status === 'cancelled'`；`blocked` 时 `next = []`；`pendingDecisions` 非空时输出。
  - **G-3 现状**：`cancelled` 且无待决定时，`cursorHint` 仍落入“没有能接着做的步骤：失败的步骤要重做（改回 running）或在决定里重试 / 停止”（:122-124）；因为 `cancelled` 无专门分支，且 `last` 含失败的步骤。
- **模型指令（三层软约束之二）**：
  - `src/host/runs/skill.ts:126` 新增「## 步骤失败：先问用户，再按决定走」：不自己替用户选、不把整体写 done/failed；`decision` 单独提交示例；三种结果与幂等/冲突说明；“还有别的失败步骤未决定时整体保持 waiting”；
  - `src/shared/dialect.ts`：DSH 段与 portable 段同步加入失败微停、`decision` 流水、`resume` 的 `pendingDecisions` 说明；
  - `schema.ts`/`args.ts` 文案（见 §3.1）。
- **画布触发**：`useRuns.decide`（`src/client/app/useRuns.ts:583-611`）→ RPC → 成功按 `replayed / notified / 未通知` 三态 `flash`（`run.decideReplay` / `run.decideNotified` / `run.decidePending`）→ `load(true)` 重读；冲突时也 `load(true)` 后提示错误。

## 6. 画布界面 — `src/client/ui/run/RunOverview.tsx`、`RunEvent.tsx`、`i18n/run.ts`、CSS

- `RunOverview.tsx:87`：`pending = openFailureDecisions(current.lastGood ?? state)`（基于盘上最后有效状态，不受草稿影响）。
- `pending.length > 0` 渲染 `<section data-testid="wl-run-decisions">`（:124）：
  - 标题 `run.decision.title` = 「失败，等你决定」；
  - 每项 `wl-run-decision`（`data-node`、`data-round`）：`run.decision.what`（`{step}` 标题、`{round}`）、`node.error` 存在时显示、三个 `button.wl-run-decide`（`data-choice`，`DECISION_CHOICES` 顺序）文案取 `DECISION_TEXT`（继续往下 / 重试这一步 / 停止整体）；`disabled={current.deciding}`；点击 `current.decide(node, round, choice)`；
  - 区尾 `run.decision.hint` 后果说明。
- `RunEvent.tsx`：流水事件渲染补 `decision`（`run.event.decision` = 「决定了失败怎么办」），显示选项标签（`run.choice.continue/retry/stop`）。
- `i18n/run.ts`：中文与英文各补 `run.event.decision`、`run.choice.*`、`run.decision.title/what/hint`、`run.decideReplay/decideNotified/decidePending`、按钮文案（`DECISION_TEXT` 映射）。行号：中文 :82-86、:130-137；英文 :228 起。
- `runOverview.module.css`：决策区布局（`.decision`、`.decisionWhat`、`.decisionError`、`.decisionActions`）。
- **G-2 现状**：渲染条件只看 `pending.length > 0`，未排除 `state.status === 'cancelled'`；整体被停止后再点按钮必定 `conflict`。

## 7. 状态转移总表（工具与画布共用语义）

| 起始（整体 / 节点） | 提交 | 结果 |
|---|---|---|
| `running` 或 `waiting`，节点 A `failed(round r)` 无决定 | —（无操作） | 无待决定（若经 `state` 写入则见下） |
| 任意（非 `cancelled`），某节点记 `failed(round r)` | — | 自动微停：整体 `waiting`，`pendingDecisions=[A@r]`，`next=[]`；note 仅在空/自动时写 `failureNote` |
| 有待决定 | `decision(A,r,continue)` | A 仍 `failed@r`；下游仅经 A 的无条件出边按既有就绪规则排入 `next`；其余待决定为空且无 `waiting` 节点 → 整体 `running`、清 note；否则 `waiting` |
| 有待决定 | `decision(A,r,retry)` | A → `pending`、轮次保留、失败痕迹清除；下一次执行轮次 r+1；整体规则同 `continue` |
| 有待决定 | `decision(A,r,stop)` | 整体 → `cancelled`；删 `note`、`next`；节点不改；此后无待决定、`next=[]`；再决定 → `conflict` |
| 有待决定（多个失败） | 处理其中一个（非 stop） | 整体 `waiting`；待决定只剩其余；`next=[]` |
| 有待决定 | 同 `(A,r)` 同 `choice` 重复提交 | 幂等：状态/流水不变；工具 `replayed: true` / 画布 `replayed: true, notified: false` |
| 有待决定 | 同 `(A,r)` 异 `choice` | `conflict`，不改盘 |
| 有待决定 | `decision(A,r',choice)`，`r' ≠ 当前轮` | `conflict` |
| 有待决定 | 改动整体为 `pending/running/done/failed`，或改 A，或启动其它 `pending/waiting`，或未开始步骤记 `done` | `conflict`（`state` 路径） |
| 有待决定 | 在途 `running/waiting` 步骤记 `done/failed/…` | 允许，正常落盘（`state` 路径） |
| `cancelled` | `decision` 且无已存同决定 | `conflict` |
| 非 `failed` / 未知节点 / 非跟踪实例 | `decision` | `conflict` / `invalid_args` |

## 8. 契约汇总

| 契约 | 位置 | 规定 |
|---|---|---|
| `state.yaml` 流水 | `src/shared/runState.ts` | `{at, node, event:'decision', round, choice, detail?, by?}`；`by:'user'` 仅画布；旧文件仍合法 |
| 工具 `state.decision` | `tool/schema.ts`、`tool/args.ts`、`runs/runProgress.ts` | `{node, round?, choice, note?}`；单独提交；错误码 `invalid_args` / `conflict` |
| RPC `run/decide` | `shared/wire/run.ts`、`host/rpc/run.ts`、`runs/runEdits.ts` | 请求 `{id, session?, decision:{node, round, choice, note?}}`；响应 `{notified, mtime, replayed?}`；错误码 `invalid_args`/`not_found`/`conflict`/`blocked`/`io_error` |
| 进度摘要 | `runs/prompts.ts` | `pendingDecisions`、`next: []` 当 blocked；`hint` 文本 |
| 通知文本 | `runs/runEdits.ts` + `runs/skill.ts` | 实例/步骤/轮次/选项/下一步指引；投递失败 → `pendingNotice` |
| UI | `RunOverview.tsx`、`i18n/run.ts` | testid：`wl-run-decisions`、`wl-run-decision`(data-node/data-round)、`wl-run-decide`(data-choice)；三按钮 |

## 9. 并发、幂等与原子性实现

- **串行**：`RunCore` 按实例串行执行操作（既有 `serial(id)`）；`RunProgress` 工具路径与 `RunEdits` 画布路径都经此队列（画布 `decideNow` 异步读写），故同一进程内同一实例的 state/决定/保存互斥。
- **幂等**：判定依据是盘上 `log`，非内存；重放短路在写盘前；通知只在首次写盘成功后发送一次。
- **原子**：`writeFileAtomic` 写临时文件再改名；失败 `io_error` 不改原文件。
- **通知一致性**：先写状态（唯一事实）再通知；通知失败/无目标入 `pendingNotice`；**已知窗口 G-5**：写后、通知前进程崩溃则通知既不发送也不暂存，重放不补发。
- **跨进程**：不保证（无文件锁），见风险 R-06。

## 10. 风险与缓解

| 风险 | 说明 | 缓解/现状 |
|---|---|---|
| R-01 模型绕过 | 软编排不能强制模型停手；可无视提示直接结束或继续 | 三层约束：阻塞 `next=[]`、`state` 守卫拒绝违规写入、文案；文档如实声明（spec §4 FR-011） |
| R-02 写后通知前崩溃 | 决定已生效但通知丢、重放不补发（G-5） | 文档化；后续可改“先记待发通知或允许重放补发”（OQ-2 / T017） |
| R-03 误导性 `cancelled` 提示 | `resume` 提示引导模型重做/重试已停止流程（G-3） | 待改 `cursorHint`（T014）；状态机本身会拒绝 |
| R-04 失效按钮 | `cancelled` 后仍显示决策卡（G-2） | 待改渲染条件（T013） |
| R-05 两路径审计不一致 | 顶层流水缺（G-1） | 语义一致；是否对齐待 OQ-1（T012） |
| R-06 多进程并发写 | 进程内锁不覆盖其它进程/手改 | 冒烟/冲突由校验兜底；声明不保证（spec FR-009/FR-011） |
| R-07 旧宿主读新文件 | 未升级宿主对新版 `by`/`choice` 的宽容度未实测 | 发布遵循 SemVer minor 告知；建议升级提示（CHANGELOG 岗位） |
| R-08 用户改主意 | 无改选 API，改选一律 `conflict` | 规格规定走直接改状态；skill 文案说明；工具冲突文案提示出路 |
| R-09 UI 未实测 | 无渲染单测/浏览器 E2E，CSS 视觉未看 | G-4：T015 增组件/交互测试与真实宿主 E2E；发布前验证 |

## 11. 里程碑（对应实现顺序）

1. **M1 共享推导**：类型、`openFailureDecisions`、`continuedFailure`、校验、`runCursor` 阻塞与 `continue` 出边、wire 契约。→ T001-T003。
2. **M2 工具路径与状态机**：`applyPatch` 自动微停/守卫、`decide`、通知暂存、`resume/progress`。→ T004-T008。
3. **M3 画布路径与界面**：`RunEdits.decide`/RPC、决策卡、三按钮、反馈、i18n、流水显示。→ T007、T009。
4. **M4 指令同步**：skill、dialect 两套文案、schema/args 描述。→ T010。
5. **M5 测试与验证**：共享/主机/RPC 自动化、全量回归、文档校验。→ T011、T016。
6. **M6 缺口收口**：G-1..G-5 与真实 E2E。→ T012-T017。

## 12. 测试策略

- **共享单测**（`tests/shared/runCursor.spec.ts`、`runState.spec.ts`）：待决定推导、校验、阻塞、`continue` 只走无条件出边并继续循环。
- **主机集成**（`tests/host/runs.spec.ts`）：自动停 `waiting`、守卫冲突、`retry`/`continue`/`stop` 语义、在途收尾、并发同决定去重、重放/改选。
- **RPC**（`tests/host/rpcRun.spec.ts`）：参数校验、落盘+通知、重放不重复写/通知、改选冲突、通知失败入 `pendingNotice`、并发并发只一条。
- **回归**：`tests/host/history.spec.ts`、`tests/shared/dialect.spec.ts` 等；17:50 复核全量 149 文件 / 907 用例（见 [acceptance.md](./acceptance.md)）。
- **缺口测试**：隔离浏览器 E2E `tests/cdp-run-decisions.mjs` 已存在（**脚本化假模型**，81 项 PASS）；仍缺 React DOM 组件/交互测试、编辑/聊天/边/文件/输入选中场景、重启恢复、真实模型与真实宿主回合 E2E（T015/T024）。

## 13. 评审发现（R-1..R-6）的期望设计与任务映射（2026-12-22 15:58 增补）

> 来源：go-review 只读评审（spec §9.1）。以下“设计”是**期望修复方向**，不是现状；现状缺口见各条与 [acceptance.md](./acceptance.md)。修复由 ds-alt 执行，任务见 [tasks.md](./tasks.md) Phase 5（T019–T024）。

### R-1 `continue` 死局（P1，T019）
- 现状：`runCursor.ts:140-146` 对已 `continue` 的 failed 节点只取 `when===undefined` 出边；无出边则 `next=[]`；`runEdits.ts:235-253` 在无待决定/无 waiting/无 pending 时把 `waiting` 改 `running`；`RunOverview.tsx:147-160` 对任何 failed 都渲染 `continue`。本 SDD 复跑：仅条件边或末端时 `state.status='running', next=[]`，`cursorHint` 仍提示“重做/重试/停止”。
- 期望设计：
  1. 在共享推导层判断可用选项：失败步骤是否有至少一条 `when === undefined` 出边（`outgoing.get(id)` 中无条件边）；把 `FailureDecision.choices` 从固定三选一改为**按节点推导**的子集：无可用无条件出边时 `['retry','stop']`，否则 `['continue','retry','stop']`（`DECISION_CHOICES` 仍是全部合法值，`state.yaml` 校验不变；旧状态/无此信息时保守视为全集或按同规则重算）。
  2. `runEdits.decideNow` 与 `runProgress.decide`：若提交 `choice==='continue'` 而当前节点无可用无条件出边 → 返回 `conflict`/`invalid_args` 并给出“该步骤没有可继续的无条件出边，请重试或停止”，不写盘、不改整体。
  3. 界面 `RunOverview` 按 `choices` 只渲染可用按钮并显示原因说明（文案新增 i18n 中/英）；`RunDecideRequest` 契约不变（`decision.choice` 仍是三选一枚举）。
  4. 测试：`tests/shared/runCursor.spec.ts` 覆盖“仅条件边/末端 → choices 无 continue”；`tests/host/runs.spec.ts` 与 `tests/host/rpcRun.spec.ts` 覆盖拒绝 `continue` 且不转 `running`；UI 测试（T015/T022）覆盖按钮数量与禁用说明。

### R-2 `cancelled` 后迟到 `state` 与在途不可强制取消（P1，T020）
- 现状：`runEdits.ts:226-229`、`runProgress.ts:541-545` 的 `stop` 只改整体 `cancelled`；`applyPatch`（`runProgress.ts:305-478`）没有 `draft.status==='cancelled'` 守卫，模型迟到的 `state` 可改节点/整体、甚至改回 `running`。插件没有 abort/取消子代理/工具。
- 期望设计（仓库可验证的防线）：
  1. `applyPatch` 开头（`decision===undefined` 分支之前或之后）加 `cancelledGuard`：`top==='cancelled'` 时，任何改整体 `status`（含 `cancelled → running/waiting/done/failed/pending`）、任何把 `pending/skipped` 步骤改 `running`、任何 `pending → done`、新增/删除节点的写入 → `conflict`（说明“整体已 cancelled，停止后不再推进”）；只允许：`log`/`note` 说明、已在途（`running`/`waiting`）步骤的收尾（`done/failed/skipped/waiting`）与附着字段。`decision` 路径已有 `runEdits.ts:184-186` / `runProgress.ts` cancelled 冲突，保持。
  2. 用户画布手改/显式重新打开不属 `state` 工具路径，不受该守卫（用户权力，spec FR-006/FR-011）。
  3. 在途强制取消：**不承诺**；写入 plan/spec/acceptance 限制（“stop 是软停止：不调度新步骤 + 通知模型停止；不终止已派发工作；宿主若不提供 abort 能力，迟到结果只能被状态层拒绝改整体”）。
  4. 测试：`cancelled` 后 `state` 改整体 `running` → `conflict`；改 `pending→running` → `conflict`；在途 `running→done/failed` → 允许；画布 `run/decide` → `conflict`；用户直接改状态文件不被拦（既有）。

### R-3 通知/唤醒的诚实边界与补发策略（P1，T021）
- 现状：`runEdits.ts:303-315` 只对 owner 会话 `notify`，无 live agent 写 `pendingNotice`；`notice.ts:25-33` 只有 `agents.get(session)` 存在才 `steer`；`tool.ts:207` 只有下次工具调用才 `takeNotices`；`runEdits.ts:175-178` replay 直接返回 `notified:false, replayed:true` 不重发；`runEdits.ts:673-693` 仅消费一次。
- 期望设计：
  1. 文案/返回：`notified:false` 的语义在 RPC/i18n 中明确为“已记下，等模型下次调用工具时送达”（已做）；当 `pendingNotice` 已存在且再提交不同决定时追加；消费后清除。
  2. 可选受控补发（OQ-6）：在 `decideNow` 的 replay 分支，如果 `record.pendingNotice` 仍存在且 owner 会话当前 live，可尝试重新 `notify` 一次，成功后清 `pendingNotice`，返回 `replayed:true, notified:true`；失败保持 `replayed:true, notified:false`。必须保证：状态/流水不新增、同一待发文本不并发重复投递（应用进程内锁/通知去重键 `instance:node:round`）。若不做，明确列为限制并测“replay 不补发”。
  3. 宿主限制：无 live agent 时不能自动拉起/恢复会话或续跑（仓库无此 API），不承诺；如需，记“宿主后续集成”。
  4. 测试：live agent steer 一次（现有 mock）、无 live agent 落 `pendingNotice` 且 UI 显示“下次调用送达”、replay 不重复写/不重复投递（若实现补发，测补发一次且只一次）。

### R-4 多失败 `stop` 后按钮残留（P2，T022；与 G-2 合并）
- 现状：`RunOverview.tsx:87` 直接 `openFailureDecisions(current.lastGood ?? state)`；go-review 复现：`cancelled` + a/b failed + a `stop` → `openFailureDecisions` 返回 `b` 三按钮；后端 `runEdits.ts:184-186` 冲突。
- 期望设计：`RunOverview` 用取消感知选择器：`state.status === 'cancelled' ? [] : openFailureDecisions(state)`（与 `runCursor.ts:134` 同源；或直接复用 `runCursor(state, doc).pendingDecisions`，但文档缺失时用前者）；`RunDecideResponse` 语义不变（仍 `conflict`）；i18n/测试：`cancelled` + 多 failed → 决策区为空；`stop` 一个后其余按钮消失。

### R-5 旧终态兼容（P2，T023）
- 现状：`openFailureDecisions(state)` 不看整体状态（`runState.ts:130-144`）；旧 `done`+failed 通过校验（`runState.ts:352-357`）→ 本 SDD 复跑 `pendingDecisions=[a]`、`hint` 称等用户决定；`runEdits.decideNow` 只拦 `cancelled`（`runEdits.ts:184-186`），`done` 下 `retry` 重置节点却整体仍 `done`（`runEdits.ts:245-252`），可复活旧运行。
- 期望设计：新增/调整共享谓词 `isPendingDecisionState(state): boolean` = `state.status === 'waiting'`（是否兼容旧整体 `failed` 由 OQ-8 定；默认仅 `waiting`）；`openFailureDecisions` 或调用包装仅在待决定态返回；修改调用点：`runCursor.ts:134`、`runOverview`、`runEdits.decideNow`（非待决定态在 `cancelled` 之外也 `conflict`，如 `done`/`pending`/`running`）、`runProgress.decide`（工具路径同样拒绝）、`runProgress.applyPatch` 守卫（只在待决定态拦截）。`state.yaml` 版本仍为 1（按 `status` 推导，不改格式；不破坏旧文件）。测试：`done`+failed、`cancelled`+failed、`waiting`+failed（正常）、旧整体 `failed`+failed（按 OQ-8 决策）；`validateRunState` 对旧状态仍合法。

### R-6 全局主动可见提示/弹窗（P1 必需，T024；2026-12-22 16:04 lead 转达用户明确要求，阻塞验收）
- 现状：决策区只在 `RunOverview`（`RunOverview.tsx:123-171`）；`RunView.tsx:959-1006` 选中节点/边/文件/输入时右栏为详情，Overview 不渲染；编辑/聊天视图或右栏关闭无提示；`useRuns.ts:43-54,410-429` 轮询仅页面可见时（5s 周期、visibility 门控）。
- 需求立场：**全局主动可见提示/弹窗是 MUST**（FR-007、SC-007/SC-008、E-22、E2E-7），不是可选增强；不得缩减为“仅 Overview 内显示/边界说明”。若宿主架构确实无法实现，任务置**阻塞**并上报，不视为验收通过。
- 期望设计（不改变后端契约，复用 `run/list`、`run/load` 与 `run/decide`）：
  1. **全局层**：在应用外壳（`RunView`/Overview 之外，App 级挂载点）渲染常驻决策容器（建议新文件 `src/client/ui/run/RunDecisionsGlobal.tsx`）：从全局实例列表 + 实例 `RunState` 计算各实例待决定（`state.status !== 'cancelled'` 过滤 + `openFailureDecisions`/待决定态谓词，与 `runCursor.pendingDecisions` 同源；跨实例列出）。呈现为固定位置浮层/横幅或弹窗（默认：右上固定卡片列表 + 每项可用选项按钮 + 可选“查看”跳转 Overview/对应实例；多条可滚动；`role="alert"`/`aria-live`），不依赖 `RunView` 是否渲染。
  2. **内容与操作**：每项显示实例名/工作流、步骤标题与 id、轮次、`error` 摘要、可用选项按钮（仅 FR-002/FR-004 可用集合：`continue` 仅在有可走无条件出边/下游时出现，否则 `retry`/`stop`；与 Overview 决策区同源）；按钮提交 `run/decide`（复用 `useRuns.decide`，在途防重入，反馈/错误与 Overview 一致，冲突重读）。提示在待决定未清空前保持可见、不自动消失；若允许关闭须留常驻重现入口（角标/下轮待决定重现）。`cancelled`/决定完 → 该项立即消失。多实例/多失败均可逐项处理。
  3. **可见性刷新**：回到前台（`visibilitychange` 为 visible 或 window `focus`）立即拉取/重读实例状态并渲染，不必等现有 5s 轮询；页面隐藏期间不要求弹窗。与 Overview 使用同一待决定口径，避免重复/不一致；同一决定被两处提交仍由后端幂等去重。
  4. **测试**：组件/交互单测覆盖非总览视图、选中对象/右栏详情、右栏关闭时全局提示出现；三按钮点击分别提交并更新/消失；`cancelled` 后消失；多失败逐一处理；`continue` 不可用时仅二按钮；中英文；`data-testid`（`wl-run-global-decisions`、项 `wl-run-global-decision` 带 `data-instance`/`data-node`/`data-round`，按钮复用 `wl-run-decide` + `data-choice`）。浏览器 E2E 扩展 `tests/cdp-run-decisions.mjs`：处于编辑视图或选中节点时触发失败 → 全局提示出现 → 直接点击选项 → 落盘/反馈/消失，回传原始输出。
  5. **约束**：不新增/改名 RPC，不改 `state.yaml`，不改宿主外壳。若 DSH 客户端没有可挂载的全局层或无法在非总览渲染，须实测报告阻塞（附证据），由 lead 与用户决定后续；不得自行缩范围或标通过。

### 任务映射
`R-1→T019`、`R-2→T020`、`R-3→T021`、`R-4→T022（合并 G-2/T013）`、`R-5→T023`、`R-6→T024（必需、阻塞验收）`；E2E 脚本 `tests/cdp-run-decisions.mjs`（ds-alt 提供）并入 T015/T024，并须含非总览/选中状态下全局提示场景。

### R-7 无归属 session 实例的 `pendingNotice` 永不可取（P1，2026-12-22 17:54 独立审阅，T025 新增）
- 现状：`runEdits.ts:334,688` `owner = record.session ?? session`；`owner===undefined` 时 `notify` 不执行但仍把正文写入 `target.pendingNotice`（`:343-344,697-698`）；`takeNotices(session)` `:705-720` 对 `session===undefined` 返回 `[]`，且只消费 `record.session === session` 的记录，故 `record.session===undefined` 写入的待发通知永远无法匹配任何会话。即使后续为实例绑定 session（`run/bind`）也不会被取走。
- 期望设计：
  1. 无归属会话（`record.session` 与调用 `session` 都缺失）时**不得写入永不可取的 `pendingNotice`**：`tellDecision`/`tell` 返回 `{notified:false, pending:false}` 或等价状态，RPC 返回 `notified:false` 且文案明确“未绑定会话，模型无法收到通知；请在绑定会话后重试或手动让模型读取状态”。或若产品允许，把通知记在实例上并允许 `run/bind` 后首次 `takeNotices`/`resume` 按实例取走——须定义归属与去重键（`runId`/instance），并测试。二选一，不得静默吞掉。
  2. 有 `record.session` 或调用 `session` 时，`pendingNotice` 存储归属与消费匹配必须一致（记录/查询使用同一个 owner key，而非一处用 `record.session ?? session` 另一处只比 `record.session`）；补测试：`record.session=undefined + session='s'`、`record.session='s' + 无 session`、二者皆无。
  3. 返回语义保持诚实：`notified:true` 仅表示 `steer` 调用被接受；`pendingNotice` 可取时才能提示“下次模型调用工具时看到”；无归属/不可取时不得显示该提示。
- 验收：新增主机单测（无归属不写永不可取通知/返回可辨识状态；绑定后可取若采用实例级；owner key 一致）；全量回归与 CLI 校验。

### R-8 `cancelled` 守卫与在途收尾/`skipped` 语义冲突（P1，2026-12-22 17:54 独立审阅，T026 新增）
- 现状：`runProgress.ts:348-389` 守卫只允许 `before==='running'` 的节点变化（`:380` 文案“只允许在途（running）步骤收尾”）；`cancelled` 后在途 `waiting` 步骤的收尾（完成/失败/停等）与 `running→skipped` 均被 `conflict`。
- 期望设计（与 FR-006 / E-14 对齐）：
  1. 允许集合：`cancelled` 后仅**已派发在途**步骤（`running`/`waiting`）可被收尾：`running → done|failed|waiting|skipped|unchanged`（如需在途停等）；`waiting → done|failed|skipped|waiting|unchanged`；禁止 `pending|done|failed|skipped` 节点开跑/复活/改状态，禁止改整体状态（`cancelled` 不可变）、禁止新增/删除节点。
  2. `running→skipped` 是否最终允许按 OQ-10/lead 决定；默认允许作为在途收尾结果（停止后不再执行），并在实现与文档一致。
  3. 保留 status/file 校验与 decision 路径冲突；`record` 日志仍如实记在途收尾。
  4. 测试：`cancelled` + `waiting` 步骤收尾（done/failed/skipped）允许；`running→skipped` 允许；`pending→running`、`done→running`、改整体 `running` 仍 `conflict`；与 E-14 在途收尾测试对齐。
- 验收：补上述主机单测/集成测试并全量回归；本 SDD 复核后更新详情与勾选。

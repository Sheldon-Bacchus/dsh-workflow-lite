# Spec 001: Workflow-Lite 步骤失败微停与用户决策闭环

**Feature Directory**: `specs/001-pause-decision-loop/`
**Status**: 草案 v1.3（2026-12-22 18:27 复核）。自动/集成/RPC 层、共享推导、隔离浏览器 E2E（**98 项 PASS，脚本化假模型，非真实 LLM**）与 915 单测已实测；全局提示层已实现并有 focus 264ms 立即刷新 E2E；**R-7（无归属会话通知不可消费）与 R-8（`cancelled` 守卫拦 `waiting/running` 收尾与 `skipped`）实现已修**，但 R-8 的 `skipped`/`waiting→failed|skipped` 断言、R-6 的编辑/聊天/边/文件/输入覆盖与 React DOM 组件测试、T014/T018/T012/T017 仍未闭合；**验收未完成**（见 §9、§9.1、§12 与 [acceptance.md](./acceptance.md)）。
**Baseline**: 分支 `feat/pause-decision-loop`，基点提交 `c02f4583b3477bc19196f11ba6dd4cd8d9449178`；18:27 复核时工作树 30 个已修改跟踪文件 `+2187 −163` + 新增 `specs/` 与 10 个未跟踪源码/测试文件（见 accept.md §1）。
**分工**: 规格/设计/任务/验收（`specs/001-pause-decision-loop/` 全部文件）由 go-sdd 编写；实现与测试由 ds-alt 编写。本仓库此前无 `specs/` 目录。
**技能加载记录（如实报告）**: 本会话 `skill` 工具拒绝加载 `community-sdd-specify` 与 `community-sdd-tasks`，原文 `Skill "community-sdd-specify" is not in session "0c0d6a9f-3cf8-48fb-924e-7cacf0b68b8c" scope or has not been explicitly granted.`（`community-sdd-tasks` 同）。因此没有“调用成功”，改为直接阅读 `E:\all-agent-workspace\codex-projects\agv\packages\community-sdd\skills\community-sdd-{specify,plan,tasks}\SKILL.md` 作为体例，并用该包 CLI 校验 `tasks.md`（结果见 tasks.md）。

---

## 0. 基线事实（2026-12-22 核实）

| 项 | 值 | 来源 |
|---|---|---|
| 目标仓库 | `E:\all-agent-workspace\dsh-projects\external\dsh-workflow-lite` | 工作目录 |
| 分支 / 基点 | `feat/pause-decision-loop` @ `c02f4583b3477bc19196f11ba6dd4cd8d9449178` | `git rev-parse HEAD`、`git status --short --branch` |
| 未提交改动 | 22 文件 `+1341 −51`；新增 `tests/host/rpcRun.spec.ts`（未跟踪） | `git diff --stat` |
| 既有规格 | 本仓库修改前无 `specs/`；外部先例 `E:\all-agent-workspace\dsh-projects\specs\022-workflow-lite-pause-after`（上游 `pauseAfter` 补丁，另一仓库）仅作体例参考，**不是**本规格基线 | 目录检查 |
| 仓库约束 | `AGENTS.md`：`pnpm run build && pnpm run typecheck && pnpm run lint && pnpm test`；公共 API = 工具接口 / 工作流 JSON / `state.yaml` 格式 / RPC 目标，新增能力按 SemVer minor；编译口径措辞（skill 提示）须在 `src/shared/dialect.ts` 两套方言同步，新增工具名须补 `DSH_ONLY_TERMS` | `AGENTS.md` |
| 本机 `pnpm exec` | 因 engines 检查触发自动安装但无 TTY 中止（exit 1，未改 `node_modules`）；改用 `node node_modules/<tool>` 直接执行 | 本会话实测 |
| 全量测试（本 SDD 实测） | `node node_modules/vitest/vitest.mjs run` → `Test Files 147 passed (147)`，`Tests 890 passed (890)`，`FULL_EXIT=0`，41.21s（stderr 有既有 React 告警 `UnseenFailures.tsx:24`，非失败） | 2026-12-22 15:49 后台作业 `pwsh-e08e03fde8ab40c0` |
| 目标用例（本 SDD 实测） | `tests/host/runs.spec.ts` 20 passed（3.40s），5 个目标文件合计 48 passed（4.08s） | 见 [acceptance.md](./acceptance.md) |
| 构建 / 类型 / lint | ds-alt 报告：全量 vitest 147 文件/890 用例 exit 0；改动文件 biome 干净；`tsc` 无新增错误（仓库既有约 138 个无关报错）；tsdown 构建成功。**本 SDD 未重跑 build/typecheck/lint**（避免写 `lib/`） | ds-alt 消息 m00159；缺口 G-4 |
| `stop` 后 `resume` 提示（本 SDD 实测） | 对 `status: cancelled` 且该步已有 `decision(stop)` 的状态调用 `cursorHint(runCursor(doc, state), 'cancelled')` 返回：`最后执行：a[failed]；没有能接着做的步骤：失败的步骤要重做（改回 running）或在决定里重试 / 停止。` | 2026-12-22 15:52 `node --experimental-strip-types` 实测，见 §7 E-16 |

---

## 1. 背景与痛点

`workflow-lite` 运行状态（`state.yaml`）已有步骤状态 `pending/running/waiting/done/failed/skipped` 与整体状态 `pending/running/waiting/done/failed/cancelled`。修改前：

1. 步骤失败只能记 `failed + error`。`runCursor` 只是不再给失败步骤排下游，但整体状态仍由模型自便（可能继续 `running`，也可能直接写 `done`），没有“必须停下来问用户”。
2. 失败后怎么办（重做、跳过接着做、全停）只存在于模型的一次性动作里：没有记录“用户当时选了什么”，也没有幂等/冲突保护；重复提交、并发的状态修改可能把选择覆盖掉。
3. 画布上没有对应的操作入口；用户不在会话里就不知道有失败在等自己。
4. 进程/会话中断后，`resume` 只能看到某个步骤 `failed`，无法区分“用户还没决定”和“已经决定继续/重试/停止”，模型只能猜。

本规格要补齐这一闭环：**失败即微停 → 用户三选一（继续 / 重试 / 停止）→ 选择绑定到实例+步骤+轮次并幂等落盘、可审计 → 通知/恢复时唤醒模型按决定继续**。同时保持插件的软编排定位（见 FR-011）。

---

## 2. 术语

| 术语 | 含义 |
|---|---|
| 失败步骤 | 运行状态中 `status: failed` 且带 `round` 的步骤；失败必须带 `error`（既有校验）。 |
| 待决定失败 | 某失败步骤在它当前轮次还没有 `decision` 流水；整体 `cancelled` 时一律不再算待决定。 |
| 决定（decision） | 用户对某失败步骤某一轮的选择：`continue` / `retry` / `stop`，可带一句说明。 |
| 微停 | 步骤失败后整体停在 `waiting`、不再自动往下做的状态（区别于步骤自身“等用户回答”的 `waiting` 和 `pauseAfter` 微停）。 |
| 轮次（round） | 步骤第几次执行（从 1 起）。决定绑定到 `(步骤 id, 轮次)`；新的一轮需要新的决定。 |
| 阻塞（blocked） | 存在待决定失败或整体已 `cancelled`；此时推导出的 `next` 必为空。 |
| 跟踪实例 | 启用了“记录运行状态”的实例（有状态文件路径，或首次 `state` 写入时创建）。 |
| 软编排边界 | 插件只能通过状态推导、写入守卫和提示文案约束模型，不能强制模型或终止其子代理/工具。 |

---

## 3. 用户故事

### US-001（P1）画布上直接决定失败的步骤怎么办

**作为**在实例面板查看运行进度的用户，**我要**在工作流有步骤失败时立刻看到「失败，等你决定」和三个按钮（继续往下 / 重试这一步 / 停止整体），**以便**不用翻状态文件就能决定，并看到「已通知模型」之类的结果反馈。

### US-002（P1）对话里模型先问、按我的选择继续

**作为**与模型协作跑工作流的用户，**我要**模型在步骤失败后自动停下来把失败原因告诉我并问怎么办，**以便**我回答后（或同时在画布点选后）决定被可靠记下，模型被唤醒并按选择继续（重试 / 继续下游 / 停止），而不是自行往下跑或自行替我选。

### US-003（P2）决定可追溯且不会被重复/覆盖

**作为**复盘或排查的用户，**我要**流水里能看到每次决定发生在哪一步、哪一轮、选了哪个、说明是什么，**以便**同一决定被重复提交（双击、重试请求、重启后重发）不会重复生效，改选会被拒绝并提示；进程重启后仍知道哪些失败还等我决定。

---

## 4. 功能需求（FR）

> 规格只规定**可观察行为和约束**；字段、函数、文件落在 [plan.md](./plan.md)。
> 2026-12-22 15:58 独立评审（go-review）发现 R-1..R-6 后，本节中标注「评审 R-*」的条目为**期望行为**；其中尚未被 ds-alt 修复并验证的部分以 §9.1 与 [acceptance.md](./acceptance.md) 的缺口表为准，不视为已实现。
> 2026-12-22 16:04 lead 转达用户明确要求：**全局可见的主动提示/弹窗是必需验收**（R-6 升级为 P1 阻塞项，见 FR-007、§9.1、T024、E2E-7）；不得以“仅总览内显示/边界说明”缩减范围，无法实现须标记阻塞而非降级。

### FR-001 失败即微停（“自动询问”的自动部分）

- 当模型通过 `state` 把某步骤记为 `failed`（带 `error`）后，如果该步骤这一轮尚无决定且整体未 `cancelled`：
  1. 整体自动转为 `waiting`；
  2. 整体 `note` 为空时自动写入说明，列出失败的步骤与轮次，并写明待选项（继续 / 重试 / 停止）；已有非空 `note` 时保留，不覆盖；
  3. 当次 `state` 返回和后续 `resume`/进度摘要必须带 `pendingDecisions`（含 `node`、`round`、可选 `choices`），且 `next` 为空；
  4. 进度提示（`hint`）必须明确写出「等用户决定失败怎么办（继续 / 重试 / 停止）」以及涉及步骤，并说明此时不能自行往下做。
- 模型侧指令（`workflow-run-state` skill、图编译后的运行状态段、`workflow_lite` 工具描述/参数说明、任务描述）必须一致要求：**先问用户、不要自己替用户选、拿到答复后用 `decision` 提交**。
- **不做**：插件不自动调用平台提问 UI；对话里的“询问”由模型按指令发起。画布侧的“自动询问”表现为实例面板无需刷新/额外操作即出现决策卡片（FR-007）。

### FR-002 三个选项

- 选项固定为三项且仅三项：`continue`（继续）、`retry`（重试）、`stop`（停止）。
- 用户可见中文标签：`继续` / `重试` / `停止`；按钮文案：`继续往下` / `重试这一步` / `停止整体`；英文界面有对应文案。
- 任何不在三项内的 `choice`（画布提交、工具参数、日志校验、RPC 校验）必须被拒绝。
- **选项可用性**（期望，评审 R-1）：`continue` 只有在失败步骤存在可走的无条件出边（`when` 为空）时才可以被提供和接受；失败步骤是末端（无出边）或只有条件边时，界面不得提供/必须禁用 `continue` 并说明原因，后端也必须拒绝（`conflict`/`invalid_args`），只保留 `retry` 与 `stop`，避免“继续”后整体 `running` 却 `next=[]` 的死局（当前缺陷见 R-1）。

### FR-003 决定与实例、步骤、轮次绑定；单次生效

- 一个决定的身份是三元组：**（实例 id，步骤 id，轮次）**；`choice` 与可选说明是内容。
- 每个 `(步骤 id, 轮次)` 至多存在一条 `decision` 流水；存在即视为已决定、不再待决定。
- 重复提交同一身份：
  - `choice` 相同 → 幂等成功，返回“已记过”（画布 `replayed: true`，工具侧 `replayed: true`），**不改状态、不加流水、不重复通知**；
  - `choice` 不同 → 冲突（`conflict`），不写盘；改主意走直接改状态（用户权力）或由模型按用户意思改状态。
- 提交内容与盘上状态对不上时一律拒绝且不写盘：
  - 轮次过期（步骤当前轮次不是提交的轮次）→ 冲突；
  - 步骤当前不是 `failed`（如已被重试/已被改回 pending）→ 冲突；
  - 未知步骤 id → 参数错误（画布/工具口径见 plan 契约表）；
  - 整体已 `cancelled` 且并非“重放一条已存在的决定” → 冲突；
  - 画布请求缺实例 id、轮次非 ≥1 的整数、选项非法 → 参数错误。
- 旧轮次的决定不影响新轮次：步骤重试后再次失败，新轮次重新进入待决定，需要新的决定。

### FR-004 三种决定的失败分支语义

**`continue`（继续）**

- 该步骤保持 `failed` 与原轮次、`error`、`finishedAt` 等失败记录，不重做。
- 失败步骤没有本轮 `verdict`，**不按条件出边分流**；只考虑其 `when` 为空的**无条件出边**作为下游（含循环回边按既有循环规则），下游步骤是否/何时就绪仍由既有推进规则（前置步骤为 `done`/`skipped` 才就绪的 `reset` 规则、在途步骤不重复排、合并点等待等）决定。
- **无路可走时不得接受 `continue`**（期望，评审 R-1）：若失败步骤没有可走的无条件出边（末端或只有条件出边），提交 `continue` 必须被拒绝且不得把整体改为 `running`/清 `note`；界面不提供或禁用该按钮。现有代码违反此条（`runCursor.ts:140-146`、`runEdits.ts:245-253`、`RunOverview.tsx:147-160`），见 R-1/T019。
- 决定后：若仍有其它待决定失败 → 整体保持 `waiting`、`next` 仍为空、`note` 更新为剩余待决定清单；否则若有 `waiting` 步骤 → 整体保持/转为 `waiting`；否则整体转 `running`（从 `waiting`/`failed` 恢复）并清理 note（见 FR-005），随后按推导出的 `next` 继续。
- 循环行为（已验证）：失败步骤经 `continue` 后，若其无条件出边构成回到上游的循环，循环回到被改回 `pending` 的步骤会按新轮次继续。

**`retry`（重试）**

- 该步骤改回 `pending`，**保留轮次**（不重置为 1）；清掉上一轮失败痕迹：`finishedAt`、`verdict`、`error`、`summary`、`outputs`。下一次执行时轮次为原轮次 + 1。
- 整体状态与其余步骤规则同 `continue` 决定之后（还有待决定 → `waiting`；否则有 `waiting` 节点 → `waiting`；否则 `waiting/failed` → `running`；清理 note）。

**`stop`（停止）**

- 整体转为 `cancelled`；删除整体 `note` 与“用户指定下一步”（`next`）字段（存在才删）。
- **不重写任何步骤状态**：失败的步骤保持 `failed`，同批在 `running`/`waiting` 的其它步骤保持原状态。
- 此后：待决定为空（被 `cancelled` 屏蔽）、推导出的 `next` 为空、不再调度新步骤；之后对任何步骤再提交决定 → 冲突；模型若查进度必须看到整体 `cancelled`（提示文案要求见 FR-008 / 缺口 G-3）。
- 插件不终止已启动的子代理或外部进程、不改它们正在写出的产出；这是软边界（FR-011）。

### FR-005 整体状态、note、多失败与等待节点

- 存在待决定失败时整体必须处于 `waiting`（除非 `cancelled`）。
- **终态兼容**（期望，评审 R-5）：待决定只对整体处于 `waiting`（及历史版本中整体为 `failed` 且含失败步骤的待迁移情形）成立；整体 `done`/`cancelled` 等终态下的历史 `failed` 步骤不得被追溯为待决定：`pendingDecisions` 为空、界面不显示决策区、`run/decide` 拒绝为 `conflict`，不得让旧 `done` 运行经 `retry` 复活。现有 `openFailureDecisions` 不看整体状态（`runState.ts:130-144`），见 R-5/T023。
- 多个步骤同时失败的待决定：
  - 处理其中一个（`continue`/`retry`）后其余仍待决定：整体保持 `waiting`，`next` 为空，待决定列表只列剩余的；
  - 最后一个待决定处理完（非 `stop`）：按是否有 `waiting` 节点决定整体保持/转 `waiting` 或回到 `running`，并清 note；
  - 对其中一个选 `stop`：整体 `cancelled`，其余失败不再待决定。
- 自动 `note` 只可在 `note` 为空、或当前 `note` 仍等于自动生成的失败说明时被覆盖；不得覆盖自定义 `note`。
- 全部待决定消失且存在 `waiting` 步骤（如微停/等回答）时，整体保持 `waiting`，不误转 `running`。
- 既有 `waiting`（等用户回答、微停）步骤与失败决定互不吞并：失败微停只处理 `failed`；`continue` 不会跳过 `waiting` 步骤。

### FR-006 决策期间对 `state` 写入的守卫（防止绕过）

整体存在待决定失败时，模型通过 `state` 写入（`decision` 除外）：

- 提交 `decision` 必须**单独提交**：同一调用若还带 `status`、`note`、`log`、`nodes` 中任何一项 → 参数错误（`invalid_args`），不写盘。
- 不得改动整体状态为 `pending` / `running` / `done` / `failed`（`conflict`）；`cancelled`/与当前相同不改等允许路径按现有校验。
- 不得直接改待决定失败步骤的状态（`conflict`）；要动它就用 `decision`。
- 不得把 `pending`/`waiting` 的其它步骤改为 `running` 开始新步骤（`conflict`）；不得把尚未开始的 `pending` 步骤记为 `done`（`conflict`）。
- **例外（必须保留）**：同一批已经派出的在途步骤（`running`/`waiting`）照常收尾——记 `done`/`failed`/`skipped` 等是允许的；它们的结果不能被守卫吞掉。
- 用户通过画布直接编辑状态/图走画布既有校验与冲突机制；`state` 守卫不是安全边界（用户可手改状态文件，见 FR-011）。
- 无待决定时，以上守卫不生效，既有 `state` 行为不变。
- **`cancelled` 后的迟到写入**（评审 R-2/R-8；**实现已修，测试部分**）：整体已 `cancelled` 时，模型迟到的 `state` 写入不得改变整体状态（不得从 `cancelled` 改回 `running`/`waiting`/`done` 等）、不得把 `pending`/`skipped` 步骤改为 `running` 排新工作；仅允许记录已派发在途步骤的收尾与说明——实现允许 `running`/`waiting` 步骤保持现状或收尾到 `done`/`failed`/`skipped`（`runProgress.ts:347-374`），仍拒绝开新步骤、复活终态、改整体。测试已覆盖 `running→failed/done`、`waiting→done`（`runs.spec.ts:1153`）与拒绝路径（`:1215`）；`waiting→failed|skipped` 与 `running→skipped` 断言待补（T020/T026）。插件**不**强制取消已派发工作（见 FR-011）。

### FR-007 画布呈现与交互

- 实例概览面板中，当存在待决定失败时自动出现「失败，等你决定」区（`data-testid="wl-run-decisions"`），无需用户刷新或额外点击；每个待决定项（`wl-run-decision`，带 `data-node`、`data-round`）展示：
  - 文案「{步骤标题} 第 {轮次} 轮失败」；
  - 该步骤的 `error`（有且非空时显示）；
  - 恰好三个按钮（`wl-run-decide`，`data-choice` = `continue` / `retry` / `stop`）：`继续往下`、`重试这一步`、`停止整体`；
  - 一行后果说明（`继续`：保留失败、沿无条件出边往下；`重试`：回到待执行、下一轮重做；`停止`：整体取消、不再往下）。
- 点击按钮：立即向后端提交该 `(node, round, choice)`；在途期间所有决定按钮禁用（防双击）；结束后恢复。
- 成功反馈必须区分三种结果：已通知模型 / 已记下、模型下次调用工具时会看到 / 这个决定已记过（重放）；并重新读取状态。
- 冲突（`conflict`）：重新读取状态并提示错误；按钮可再次操作，不卡死。
- 决策历史：流水视图（运行事件列表）显示 `decision` 事件及所选选项（继续/重试/停止）；中文与英文界面均覆盖。
- **整体 `cancelled` 后不得再显示可点击的决策按钮**（已修，G-2/T013/T022；E2E 覆盖）。
- 按钮/区块提供稳定 `data-testid` 供自动化与浏览器 E2E 定位（已实现：`wl-run-decisions`、`wl-run-decision`、`wl-run-decide`）。
- **全局主动可见提示/弹窗（必需；评审 R-6 升级，2026-12-22 16:04 lead 转达用户明确要求）**：只要应用内任一受跟踪实例存在待决定失败（整体未 `cancelled`），无论当前处于运行总览、绘图/编辑视图、聊天视图、已选中节点/边/文件/输入致右栏显示详情、或右栏关闭，**都必须无需用户操作即主动显示全局可见的提示/弹窗**（固定浮层、横幅或弹窗任选，见 plan.md R-6）：至少包含实例/工作流、失败步骤与轮次、`error` 摘要，以及可用选项按钮（恰为 FR-002/FR-004 的可用集合，不含被禁的 `continue`；可另带“查看/跳转总览”入口）。提示在待决定消除（已决定到无待决定，或整体 `cancelled`）前持续可见、不得自动消失；若允许手动关闭，须保留常驻重现入口（如角标/下轮待决定重现），不能永久隐藏。多个实例/多失败须全部可达并可逐项处理。页面不可见（最小化/切后台）期间不强求弹窗，但回到前台/重新聚焦必须立即刷新并显示，不得等 5s 轮询或依赖页面可见才更新。它与总览内决策区同源（同一 `pendingDecisions`/可用集合）并共用 `run/decide`，不得重复提交或给出不同选项。若客户端架构无法全局渲染，必须记为**阻塞**并上报，不得以“仅总览内显示”或删减需求作为替代交付（**实现已修，覆盖部分**：App 级 `RunDecisionsGlobal` + 2.5s 轮询；98 项 E2E 覆盖选中节点、右栏关闭、`visibility=hidden` 抑制与 focus 后 **264ms** 立即出现；仍缺编辑/聊天视图、边/文件/输入选中、多实例列表 E2E 与 React DOM 组件测试；见 R-6、T015/T024、E-22）。
- 决策区对每个待决定项只展示**可用选项**（R-1）：无可用无条件出边时只有 `重试` / `停止` 两个按钮，并给出一行原因。

### FR-008 通知、恢复与唤醒

- **画布提交决定**（`run/decide`）成功落盘后，必须尽最大努力通知目标会话：目标 = 实例记录归属的会话，缺省用请求携带的 `session`。
  - 通知文本必须包含：实例 id / 工作流、步骤 id 与标题、轮次、所选选项的文案、用户说明（有则含）、下一步指引（`continue`/`retry` → 按最新状态/`resume` 接着做；`stop` → 整体已停止、不要继续或重试）；并说明该决定已写入状态文件。
  - 通知成功 → 返回 `notified: true`；未送达但**有目标会话**（投递失败或显式不通知）→ `notified: false`，通知文本按目标暂存为 `pendingNotices: [{to, text}]`，只在该目标会话下一次工具调用结果里带出；若 `record.session` 与请求 `session` 都无（无目标）→ **不得写入任何待发通知**（避免永不可取的记录，R-7），返回 `notified: false` 且不带 `noticeTo`，界面/文案必须说明“这个实例没有可通知的会话，模型重新读取状态文件时才能看到”。
  - 待发通知取回必须整批适配工具输出容量（`hasPendingNotices(session, fits)` / `takeNotices(session, fits)`）：容量容纳全部待发才整批带出并消费，放不下则一条都不取、保留到下次，不能部分消费或超限截断（R-7/G-6）。
  - 状态写入先于通知且是唯一事实来源；通知丢失不丢决定。
  - 重放（同一决定已记过）不得再次通知（`notified: false` + `replayed: true`）。
- **工具路径提交决定**（`state` 的 `decision`）：不发送会话通知（模型自己发起、即时返回新的 `status`/`next`/`pendingDecisions`）。
- **恢复/进度查询（`resume` / 进度摘要）**：
  - 存在待决定 → 返回 `pendingDecisions`、`next: []`，`hint` 写明等用户决定；模型按 skill 先问用户、提交决定后再继续，不能按步骤清单猜；
  - 已决定 `continue`/`retry` 且就绪 → 返回按新状态推导的 `next`（重跑 `resume` 仍按已记录决定续跑）；
  - 整体 `cancelled` → `next: []`，且提示必须明确“用户已停止 / 整体已取消，不要继续或重试失败步骤”（实现已修，G-3；缺专属回归断言，T014）；
  - 进程重启/会话中断后，待决定与已决定都从状态文件（`failed` 节点 + `decision` 流水）重新推导，不依赖进程内内存。
- **模型收到决定通知后**：必须重新读状态（`state` 或 `resume`）按最新结果继续；不得对同一决定重复询问用户。
- **“通知”的诚实边界**（评审 R-3/R-7，期望措辞）：只有 owner 会话当前存在已注册的 live agent 时插件才能主动 `steer` 唤醒（`notice.ts:25-33`、`runCore.ts:46-47`），且 `notified:true` 只表示 `steer` 调用被接受，**不保证模型已消费或已续跑**；会话已结束/被回收/未注册时，仅在**有目标会话**时写入该会话的 `pendingNotices`，等该会话**下一次工具调用**时由 `takeNotices(session, fits)` 带出（`tool.ts:207`），插件不创建/恢复会话、不保证及时消费；无目标会话时不写待发、无 `noticeTo`，界面用 `run.decideNoSession` 说明“没有可通知的会话”，不得声称已唤醒、已续跑或“模型下次调用时看到”。重放不重发（`runEdits.ts:175-178`；OQ-6 默认）；未消费待发的受控补发仍不提供。旧字符串 `pendingNotice` 迁移：有归属 session 转 `{to,text}`，无归属丢弃（`store.ts`）。`pendingNotices` 若在模型下次调用前又发生写后通知前崩溃则丢失（FR-009/G-5）。

### FR-009 并发、幂等与原子性

- 同一实例的状态写入与决定（工具 `state`、画布 `run/decide`、画布保存）必须串行化；并发提交同一决定最终只产生 **1 条** `decision` 流水、最多 **1 次** 通知；其余请求识别为重放（画布/工具都不重复生效）。
- 决定在读取当前盘上状态后校验；冲突时绝不写盘；写入必须原子（写失败不留下半截文件），保留字段与格式校验。
- 状态文件当前无法解析或不合法时，画布决定被拒绝为 `blocked`（附问题清单），不得覆盖修复；状态文件缺失 → `not_found`；未启用运行状态的实例 → `invalid_args`；实例 id 不合法 → `invalid_args`。
- 崩溃窗口：状态写入成功但通知尚未发出时崩溃 → 决定已生效，通知可能丢失，且重放不会补发（已知限制 G-5）。
- 待发通知与工具输出：同一会话的待发通知按序整批取回并删除（`takeNotices`）；仅当本次工具输出能容纳全部待发时才取（fits 全有或全无），否则保留待下次；普通 `state`/`resume` 输出与通知文本共用容量，超限时不得截断通知或丢单（R-7/G-6）。
- **不承诺**跨进程互斥（插件进程内串行锁）；多进程同时写同一状态文件不在保证范围（风险 R-06）。

### FR-010 持久化、审计流水与两条路径一致

- `decision` 流水条目必须包含：`at`（ISO 8601 带时区）、`node`、`event: "decision"`、`round`（≥1 整数）、`choice`（三选一）；可选 `detail`（用户/模型转述的说明）与 `by: "user"`（画布/用户来源）。
- 状态校验必须拒绝：`decision` 缺 `node` / `round` / `choice`、`choice` 非枚举、非 `decision` 事件带 `choice`、未知字段等；旧状态文件（无 `decision`）仍合法可读。
- 流水只追加不改写；审计可回答：哪一步、哪一轮、选了哪个、谁提交（`by` 归因画布用户）、说明是什么。
- 两条提交路径（工具 `state` 的 `decision` 与画布 `run/decide`）对同一初态、同一选择的**状态结果**（`status`、节点字段）、待决定推导、幂等/冲突语义必须等价。
- 已知差异：画布路径的 `decision` 条目带 `by: "user"`（预期差异）；画布路径不追加整体状态流水条目、工具路径会追加（G-1，期望对齐，见 tasks T012）。
- 运行历史存档（`keepHistory`）在失败、重试、画布标完成等节点已有覆盖（`tests/host/history.spec.ts`），决定不破坏它。

### FR-011 不受影响的范围与软编排边界

- **适用对象**：仅开启了运行状态的实例（有状态文件路径，或首次 `state` 写入创建）。未启用运行状态的实例、普通对话、非工作流步骤的失败**不受影响**：不出现决策按钮、不产生 `pendingDecisions`、不自动改状态；对未跟踪实例提交画布决定返回 `invalid_args`。
- **既有能力保持不变**：`waiting`/`note` 等用户回答、步骤 `pauseAfter` 微停、`next` 用户指定、循环与轮次、条件出边（按 `verdict`）、用户直接改状态/图与冲突校验。失败决定不替代它们；`continue` 对失败步骤只走无条件出边。
- **软编排边界（如实声明，非强制）**：
  1. 机制约束只有三层：推导层（阻塞期间 `next` 为空）、写入守卫（违规 `state` 写入被拒）、文案层（skill / 提示 / 工具描述）。
  2. 插件不能强制模型调用提问工具、不能让模型停手或结束回合；模型仍可能无视指令自行继续，或被宿主/用户直接打断。会话之外的普通对话不会被插件接管。
  3. 插件不终止、不撤回已启动的子代理/工具/外部进程；`stop` 只停止后续调度与整体状态推进。已派发步骤的结果仍可被记录。
  4. 插件不锁定状态文件：用户或外部工具直接手改 `state.yaml` 可绕过写入守卫；此类写入仍受文件格式与状态校验约束，但不受 `state` 守卫约束。
  5. 失败信息来自模型如实记录；若模型不记 `failed`，插件无法感知失败。
  6. 无“用户改主意”的再决策 API：决定一经记录，改主意由用户直接改状态/图表达（规格刻意如此，避免历史被改写）。
  7. `stop` 只写整体 `cancelled` 并通知模型停止后续工作；插件**不**立即终止已派发的子代理/工具/外部进程，也无法保证它们在 `cancelled` 后不再写入。状态层守卫只拒绝整体再改与开新步骤/复活终态；已派发在途 `running`/`waiting` 步骤的收尾结果仍按 FR-006 允许记录（`done`/`failed`/`skipped` 或保持），强制中止需宿主能力，列为限制，不承诺。

### FR-012 兼容性与版本

- 按 `AGENTS.md` 的 SemVer 口径：新增 RPC 端点 `run/decide`、`state` 新参数 `decision`、`state.yaml` 新流水事件与可选 `choice` 字段 → 属于新增能力，应随下个 **minor** 版本发布（CHANGELOG 由发布流程负责，不在本 SDD 写入范围）。
- 旧状态文件（无 `decision`、无 `choice`）仍可读、可继续运行；新状态文件在未升级宿主上应至少不破坏读写（由状态校验/宽容字段保证，旧版行为未实测——风险 R-07）。
- 不新增工具名（仍是 `workflow_lite`），编译后的运行状态段与 `workflow-run-state` skill 在 DSH 与 portable 两种方言中同步（`src/shared/dialect.ts` 两套提示已同步；方言一致性测试见 `tests/shared/dialect.spec.ts`，全量通过）。
- 与 `pauseAfter` 微停、`waiting`、`next`、`pinned` 共存；不修改它们的语义。

---

## 5. 非功能需求

- **NFR-001 原子/一致**：决定与状态写入原子；冲突不落盘；文件保留 YAML 既有字段。
- **NFR-002 可恢复**：所有决定语义可从状态文件 + 流水重算；进程重启/会话中断不丢待决定与已决定。
- **NFR-003 幂等**：同一决定重复/并发提交只生效一次、只通知一次。
- **NFR-004 双语文案**：中文/英文界面、日志、通知文本均完整。
- **NFR-005 可测试/可自动化**：稳定 `data-testid` 与固定错误码（`invalid_args` / `conflict` / `blocked` / `not_found` / `io_error`）。
- **NFR-006 模块边界**：类型与推导留在 `src/shared`；主机规则在 `src/host/runs`；RPC 校验在 `src/host/rpc`；界面在 `src/client`；提示文案集中在 `dialect.ts` / `skill.ts` / `prompts.ts`；不新增运行时依赖。

---

## 6. 成功标准（SC）

| 编号 | 成功标准（可验证） | 状态 |
|---|---|---|
| SC-001 | 记录步骤 `failed` 后，`state` 响应与 `resume` 进度摘要满足：整体 `waiting`、`note` 含失败步骤与待选项、`pendingDecisions` 列出该 `(node, round, choices)`、`next` 为空、`hint` 提示等用户决定；不会自动把整体写成 `done`。 | 自动化覆盖（`tests/host/runs.spec.ts:592`、`tests/shared/runCursor.spec.ts:186`） |
| SC-002 | 三种选择语义：`continue` 保留失败且仅排无条件出边下游（含循环）；`retry` 清失败痕迹、保留轮次、下一次轮次 +1；`stop` 整体 `cancelled`、`next` 空、待决定空、后续决定冲突。 | 自动化覆盖（`runs.spec.ts:592/782/844`） |
| SC-003 | 守卫：`decision` 与 `status/note/log/nodes` 同调用 → `invalid_args`；待决定时改整体、改失败步骤、开新步骤或给未开始步骤记 `done` → `conflict`；在途步骤收尾仍允许；`cancelled` 后仅允许已派发在途 `running`/`waiting` 收尾（含 `skipped`），不得开新步骤/复活终态/改整体。 | 自动化覆盖（`runs.spec.ts:592/724/1153/1215`）；`cancelled` 允许集合的 `waiting→failed|skipped`、`running→skipped` 专属断言待补（T020/T026） |
| SC-004 | 幂等/并发/冲突：同决定（顺序或并发）只记 1 条流水、只通知 1 次、其余 `replayed: true`；改选、过期轮次、非失败步骤、`cancelled`、未知步骤均拒绝且不改盘。 | 自动化覆盖（`rpcRun.spec.ts:133/163/226`、`runs.spec.ts:844`、`runCursor.spec.ts:186`） |
| SC-005 | 通知：成功 `notified: true` 且文本含实例/步骤/轮次/选项/指引；有目标但投递失败 → `notified: false` 且按目标写入 `pendingNotices`，`takeNotices(session, fits)` 整批可取回（超限全有或全无）；无目标不写待发且 UI 不声称模型会看到；重放不重复通知。 | 自动化覆盖（`rpcRun.spec.ts` 5 用例；`runs.spec.ts:1048,1072,1087,1110,1125`；UI `run.decideNoSession` 文案） |
| SC-006 | 持久化/恢复：重启后从状态文件重新推导的待决定、`next`、阻塞状态与重启前一致；损坏/非法状态 → `blocked`；缺失 → `not_found`；无状态 → `invalid_args`。 | 部分自动化；边界见 E-08/E-09（代码已读，专属断言未见） |
| SC-007 | 画布：待决定时显示决策区与三按钮，点击落盘并反馈，请求在途禁用；**并在任一视图/选中状态（非总览、右栏详情、编辑/聊天视图、右栏关闭）主动全局可见（全局提示/弹窗，含可用选项按钮，待决定消除前持续、`cancelled` 即隐、复聚焦立即刷新）**；`cancelled` 后不显示可点按钮；流水显示 `decision` 及选项；中英文覆盖。 | **部分/未闭合**：总览与 App 级全局层已实现，98 项隔离 E2E 覆盖选中节点、右栏关闭、`visibility=hidden` 抑制与 focus 后 **264ms** 立即出现（<2.5s 轮询）；但无 React DOM 组件测试，E2E 未覆盖编辑/聊天视图与边/文件/输入选中、多实例全局列表（T015/T024） |
| SC-008 | 真实宿主 E2E：在 DSH Web GUI 走通“步骤失败 → 出现三按钮 → 点击选择 → 模型会话被通知并按决定继续/停止”一轮，**含处于非总览视图/选中对象时全局提示主动弹出的场景**，含 `stop` 分支与重启恢复。 | **部分**：隔离真实宿主 + headless Chrome 的 **98 项 PASS / 0 FAIL**（含 Overview 三按钮、选中节点/右栏关闭全局提示、focus 264ms、stop、live owner 真实鼠标点击后**脚本化假模型**调用 `resume/state` 继续/停止）；**非真实 LLM**，缺编辑/聊天/边/文件/输入场景与重启恢复 E2E（T015/T024） |
| SC-009 | 回归：全量 vitest 通过、exit 0；改动不破坏既有 `waiting`/`pauseAfter`/`next`/方言编译。 | **通过**：18:25–18:27 go-sdd 独立复跑 149 文件 / 915 用例 exit 0（41.78s）；go-resume 日志 149/915 42.02s、build/tsc/biome exit 0；四件套见 T016 |
| SC-010 | 文档：`tasks.md` 可被 `community-sdd` CLI 解析并选出当前执行子图；spec/plan/tasks/acceptance 相互引用一致。 | 见 tasks.md §校验 |
| SC-011 | 两路径一致：工具 `decision` 与 `run/decide` 对同一初态同一选择产生相同 `status`、节点字段、`decision` 流水语义、`pendingDecisions` 与 `next`；差异仅限 `by: "user"` 归因与（待定）顶层流水。 | 语义已同；**顶层流水差异 G-1 未闭合**（T012；OQ-1 审计流水 SHOULD 对齐的豁免待确认） |
| SC-012 | 兼容/边界：普通对话与未跟踪实例不触发决策路径；`run/decide` 对未跟踪实例 `invalid_args`；双套方言提示一致；无新工具名。 | 代码与方言测试支持（方言测试全量通过） |

---

## 7. 边界场景与失败模式

| 编号 | 场景 | 期望行为 | 证据/状态 |
|---|---|---|---|
| E-01 | 同一决定被双击/并发提交/重试请求 | 只生效一次、只通知一次；其余 `replayed: true`、`notified: false` | 已测（`rpcRun.spec.ts:226`、`runs.spec.ts:844`） |
| E-02 | 已决定后改选另一个 `choice` | `conflict`，不改盘；改主意走直接改状态 | 已测（`rpcRun.spec.ts:163`；工具侧同规则） |
| E-03 | 提交过期轮次（步骤已进入下一轮或已改状态） | `conflict`，不改盘 | 已测（`rpcRun.spec.ts` 过期 round 用例） |
| E-04 | 未知步骤 / 缺字段 / 非法选项 / 轮次非正整数 | `invalid_args`（未知步骤在工具侧可能 `invalid_args`，画布侧 `invalid_args`/`conflict` 按契约） | 已测（`rpcRun.spec.ts:133`、`runs.spec.ts:592`） |
| E-05 | 整体已 `cancelled` 后提交决定 | `conflict`（已存在决定的同选择走重放） | 已测（stop 用例与代码 `runEdits.ts:184-186`） |
| E-06 | 两个以上步骤同时失败待决定 | 决定一个后仍 `waiting`、`next` 空、待决定只列剩余；全处理完才 `running`；任一 `stop` → 整体 `cancelled`、全部不再待决定 | 实施已存在；E2E 覆盖多失败与双失败 `stop`，**逐一决定后保持 `waiting` 的专属断言待补**（T018） |
| E-07 | 整体已有自定义 `note` | 自动微停不得覆盖自定义 note；仅当 note 为空或等于上次自动失败说明时更新 | 代码已读（`runEdits.ts:256-278`）；**专属断言未见**（T018）；`rpcRun.spec.ts:234` 覆盖图快照缺失 fail-closed，不等价于自定义 note |
| E-08 | 状态文件不可解析 / 校验不合法 | 画布决定 `blocked` + issues，不覆盖；工具读取 `blocked` | 代码在；**损坏 YAML/非法校验的专属断言未见**（T018） |
| E-09 | 状态文件缺失 / 实例不存在 / 无状态路径 | `not_found` / `not_found` / `invalid_args` | 代码在；**状态文件缺失/未跟踪实例的专属断言未见**（T018） |
| E-10 | 原子写失败 | `io_error`，不改盘 | 代码已读（`runEdits.ts:260-267`） |
| E-11 | 通知目标缺失/投递失败/显式不通知 | 有目标且投递失败/显式不通知：`notified: false`，文本按目标入 `pendingNotices: [{to,text}]`，下次该会话工具调用整批带出（超限则全有或全无）；无目标（`record.session` 与请求 `session` 都无）：`notified: false`、不写待发、无 `noticeTo`，UI 用 `run.decideNoSession` 诚实说明；决定已落盘 | 已测（`rpcRun.spec.ts` 5 用例；`runs.spec.ts:1048,1072,1087,1110,1125`；`runEdits.ts:350-358`） |
| E-12 | 状态已写、通知未发前进程崩溃 | 决定保留；通知可能丢失；重放不补发；靠下次 `state`/`resume` 看到新状态 | **已知限制 G-5**（T017 未闭合；OQ-2 待确认） |
| E-13 | 模型无视 skill：自行把整体写 `done`、开新步骤、替用户选 | 写入被守卫拒绝（`conflict`）；若模型直接结束回合则无法强制——软边界 | 守卫已测；软边界如实声明（FR-011） |
| E-14 | `stop` 时同批还有 `running`/`waiting` 步骤 | 不终止、不立即改其状态；整体 `cancelled`；这些步骤后续收尾仍可记录（`done`/`failed`/`skipped` 或保持）；`next` 保持空；不得开新步骤/复活终态/改整体 | **实现已修**（`runProgress.ts:347-374` 允许 `running`/`waiting` 收尾）；`runs.spec.ts:1153` 覆盖 running→failed/done 与 waiting→done，`:1215` 拒绝路径；**缺 waiting→failed|skipped 与 running→skipped 断言（T026）**；**不中止子代理/工具/进程为限制** |
| E-15 | `cancelled` 后实例面板仍有其它未决定失败 | **应隐藏决策按钮**；当前已改为 `pendingFailureDecisions`（`isPendingDecisionState` 排除 `cancelled`） | **已修（T013/T022）**：`runState.spec.ts`、`runDecisionsGlobal.spec.ts:128`、E2E 检查 49–50 |
| E-16 | `stop` 后模型调用 `resume` | **应提示已停止、不要重试/继续**；实现改为专用 `cancelled` 文案 | **实现已修**（`prompts.ts:89-90`）；**缺针对新文案的专属回归断言**（T014 未闭合） |
| E-17 | 两路径审计流水 | 画布路径缺整体状态流水、带 `by:"user"`；工具路径有整体状态流水、无 `by` | **缺口 G-1 仍未闭合**（T012；OQ-1） |
| E-18 | 普通对话 / 未启用运行状态的实例 | 不出现决策区、无待决定、不改状态；对未跟踪实例决定 → `invalid_args` | 代码已读（`runEdits.ts:148-151`、`RunOverview` 仅在实例面板）；E2E 未做 |
| E-19 | 外部/用户直接手改 `state.yaml` | 允许（用户权力）；绕过 `state` 守卫；仍受读取时的格式/状态校验；模型下轮读到最新状态 | 软边界声明 |
| E-20 | 多进程同时写同一状态文件 | 不保证（只有进程内按实例串行） | 已知限制 R-06 |
| E-21 | 步骤失败但模型不记 `failed`（或错记） | 插件不感知，无待决定 | 软边界声明 |
| E-22 | 位于非总览视图（编辑/聊天）或已选中节点/边/文件/输入、右栏显示详情或右栏关闭时，某实例步骤失败待决定 | 全局提示/弹窗立即主动出现（无需刷新/切换），含实例、步骤、轮次、`error` 摘要与可用选项按钮；可在提示内直接提交决定；`cancelled`/决定完消失；回到前台立即刷新 | **部分闭合（R-6 全局层已实现）**：98 项 E2E 覆盖选中节点（Overview 不渲染）、右栏关闭、`visibility=hidden` 抑制与 `focus` 后 **264ms** 立即出现（<2.5s 轮询）；**未覆盖编辑/聊天视图、边/文件/输入选中、多实例全局列表；无 React DOM 组件测试**（T015/T024） |

---

## 8. Out of Scope（本规格不做）

- 不新增/改动 `pauseAfter` 微停机制、子代理派发策略、`next` 用户指定、条件出边判定规则。
- 不实现插件自动调用宿主原生提问 UI（宿主 `ask_user_question`）；全局主动提示限于本插件在 DSH Web 应用内渲染的全局提示/弹窗（**必需**，见 FR-007），不修改宿主外壳。
- 不实现硬门禁：不强制模型停手、不终止子代理/进程、不锁定状态文件。
- 不做“已决定后再决策/改选”的改写 API（改主意用直接改状态表达）。
- 不做跨进程文件锁或分布式幂等。
- 不做运行历史 UI 的额外改版（除显示 `decision` 事件与选项）。
- 不更新 CHANGELOG/版本号/发布（由发布流程负责；本规格只声明应归 minor）。
- 不修改本仓库之外的文件（包括 DSH 宿主、外部先例 022 规格）。

---

## 9. 现状与期望的差异（Gap 总表）

| 缺口 | 现状 | 期望 | 影响 | 任务 |
|---|---|---|---|---|
| G-1 两路径顶层流水不一致 | 画布 `decideNow` 只追加 `decision` 流水（带 `by:"user"`），不追加整体状态流水；工具 `decide` 经 `recordTop` 追加 | 状态/推导一致（已满足）；审计流水建议对齐，或由 lead 确认豁免 | 复盘观感不一致；推导不受影响 | **仍未闭合**（T012/OQ-1） |
| G-2 `cancelled` 后仍显示决策按钮 | **已修**：Overview 与全局层改用 `pendingFailureDecisions`（`cancelled`/`done` 为空） | 整体 `cancelled` 时不渲染按钮/区块 | — | 已闭合（T013/T022） |
| G-3 `stop` 后 `resume` 提示误导 | **实现已修**：`prompts.ts:89-90` 对 `cancelled` 返回“整体已取消…不要重启或继续任何步骤…汇报” | 整体 `cancelled` 时提示用户已停止、不要继续/重试 | — | **缺回归断言**（T014 未勾选） |
| G-4 界面与真实宿主验证缺失 | 18:22 隔离浏览器 E2E **98 项 PASS / 0 FAIL**（真实宿主 + headless Chrome + **脚本化假模型**）：含 live owner 真实鼠标点击 Overview 三按钮、通知进入 mock 请求后假模型调用 `resume/state`、focus 后 264ms 全局提示；但无 React DOM 组件测试，缺编辑/聊天/边/文件/输入与重启恢复 E2E；真实 LLM 未验证；四件套已有通过日志（915 单测 / build / tsc / biome） | 全视图交互测试 + 真实模型/宿主 E2E + 构建验证 | SC-007/SC-008 部分 | T015、T024（T016 已闭合） |
| G-5 写后通知前崩溃窗口 | 状态原子写成功后若进程在 `notify` 前崩溃：决定生效但通知既不发送也不进 `pendingNotice`；重放不补发 | 可接受为已知限制（文档化），或改为先写待发通知/可重放补发 | 极端窗口会丢一次唤醒；决定不丢，模型下次调用会看到状态 | **列为已知限制**（T017；OQ-2 待确认） |
| G-6 无归属 session 实例的 `pendingNotice` 不可消费（**P1，17:54 lead 转达独立审阅；18:24 已修**） | **原缺口**：`owner = record.session ?? session` 无定义时仍写 `pendingNotice`，`takeNotices` 永不匹配。**18:24 复核修复**：`runEdits.ts:350-358` 无 target 直接 `{notified:false}`（无 `noticeTo`、不写待发）；有 target 投递失败写 `pendingNotices: {to,text}` 并返回 `noticeTo`；`hasPendingNotices`/`takeNotices(session, fits)` 按 `to===session` 匹配且 fits 全有或全无；`store.ts` 旧字符串迁移有归属则转 `{to,text}`、无归属丢弃；`runs.spec.ts:1048,1072,1087,1110,1125` 覆盖三组合、归属优先、fits、旧格式迁移；UI `run.decideNoSession` 诚实说明 | 无归属会话的实例不得写入永不可取的通知；要么禁止 `pendingNotice`（返回明确未通知/错误），要么在实例绑定 session 后按同实例归属可取；无 owner 时 UI/返回值不得暗示“下次工具调用会看到”；工具输出容量不足不得部分消费 | 决定已落盘但模型永远不会收到通知（无 live、无 pending 可取），静默失效 | **已修并按验收关闭**（T025、T021；限制：真实 LLM 未验证、无 live agent 不唤醒、fits 仅测试全有/全无） |
| G-7 `cancelled` 守卫拒收 `waiting` 在途收尾与 `running→skipped`（**P1，17:54 lead 转达独立审阅；18:24 实现已修、测试部分**） | **原缺口**：`runProgress.ts:348-389` 守卫仅允许 `before==='running'`，`waiting` 收尾与 `running→skipped` 均 `conflict`。**18:24 复核修复**：`runProgress.ts:347-374` 允许 `(running|waiting)` 保持或收尾到 `done/failed/skipped`，文案改为“只允许在途（running / waiting）步骤收尾（done / failed / skipped）或写进度”；`runs.spec.ts:1153` 覆盖 running→failed/done 与 waiting→done，`:1215` 拒绝新开始/复活终态/改整体 | 与 FR-006/E-14 对齐：`cancelled` 后允许**已在途**的 `running`/`waiting` 步骤收尾（`done/failed/skipped/waiting` 等终态/停等），禁止开新步骤、复活终态、改整体；`skipped` 的允许范围须写入规格与测试 | 停止后在途兄弟步骤结果无法落账，`skipped` 分支被拒；与 SDD 声明的在途收尾规则冲突 | **实现已修；测试未闭合**：缺 `waiting→failed|skipped`、`running→skipped` 专属断言 → T026（T020 保持未勾选） |

## 9.1 独立评审发现（go-review，2026-12-22 15:58；只读审查 + 纯函数复现）

> 证据级别：R-1/R-4/R-5 有 go-review 的 `node --experimental-strip-types` 纯函数复现且经本 SDD 在 16:00 复跑 `runCursor`/`cursorHint` 确认（输出见 acceptance.md §2.4）；R-2/R-3/R-6 为代码审查结论。**以下表格保留 15:58 审查时的原始现状与期望**，18:24 最终复核状态以 §9 G-6/G-7、§12 与 acceptance.md 为准：R-1/R-4/R-5/R-7/R-8 实现已修；R-2 实现已修但测试部分；R-3 实现已修并关闭 T021（限制仍在）；R-6 部分覆盖；T019/T021/T022/T023/T025 已关闭。

| 评审 ID | 级别 | 现状（实证） | 期望（规格立场） | 归属/限制 | 任务 |
|---|---|---|---|---|---|
| R-1 `continue` 死局 | P1 | 失败步骤仅有条件出边或为末端时，点“继续”后整体 `running`、`next=[]`、无待决定，`hint` 仍提示“要重做/重试”；`runCursor.ts:140-146`、`runEdits.ts:235-253`、`RunOverview.tsx:147-160`。本 SDD 复跑：R1a/R1b → `stateStatus=running,next=[]`；R1c（无条件边）→ `next=[b@1]` | 无可走无条件出边时不提供/不接受 `continue`（只留 `retry`/`stop` 并解释），后端校验；补末端、仅条件边测试 | 仓库可修 | T019 |
| R-2 `cancelled` 后被迟到 `state` 复活 | P1 | `stop` 只改整体状态；`applyPatch` 无 cancelled 守卫（`runProgress.ts:305-478`），迟到写入可改节点/整体甚至改回 `running`；无任何 abort/取消已派发工作（`runEdits.ts:226-229,301`） | 状态层：整体 `cancelled` 后模型写入不得改整体、不得开新步骤，只许在途收尾；强制取消在途属宿主能力，**明示为限制** | 守卫仓库可修；强制取消依赖宿主 | T020 |
| R-3 “主动唤醒”依赖 live agent | P1 | `tellDecision` 仅在 owner 会话有 live agent 时 `steer`（`notice.ts:25-33`）；否则写 `pendingNotice`（`runEdits.ts:303-315`），要等下次工具调用 `takeNotices`（`tool.ts:207`）；replay 不重发（`runEdits.ts:175-178`） | 文案/UI 诚实（“已通知 live 模型” vs “下次工具调用看到”）；未消费 `pendingNotice` 的补发/重试策略由 OQ-6 决定并实现或列为限制；**不承诺**无 live agent 时自动拉起会话续跑 | 仓库可改文案/重试；拉起会话依赖宿主 | T021 |
| R-4 多失败 `stop` 后其余按钮残留 | P2 | `RunOverview.tsx:87` 直接 `openFailureDecisions(state)` 未过滤 `cancelled`（cursor 已屏蔽，`runCursor.ts:134`）；go-review 复现：cancelled + a/b failed + a `stop` → `pending=[b]`，点后 `conflict`（`runEdits.ts:184-186`） | UI 与 cursor 同源（`cancelled` 时为空），补“多失败→stop→其余按钮消失”测试 | 仓库可修（并入 T013→T022） | T022 |
| R-5 旧 `done`/`cancelled`/历史 `failed` 被追溯为待决定 | P2 | `openFailureDecisions` 不看整体状态（`runState.ts:130-144`）；旧 `done`+failed 通过校验（`runState.ts:352-357`）并列出待决定（本 SDD 复跑：`pending=[a]`、`hint` 称“等用户决定”）；`run/decide` 对 `done` 仍可加决定（`runEdits.ts:184-186` 只拦 `cancelled`），`retry` 在 `done` 下不转 `running` 但节点已重置，可复活旧运行 | 只在整体待决定态（`waiting`；兼容迁移整体 `failed`）开放决定；旧终态 `pendingDecisions=[]`、无按钮、`run/decide` → `conflict`；不轻易改 `state.yaml` 版本（按 status 推导优先） | 仓库可修 | T023 |
| R-6 缺少全局主动可见提示/弹窗 | **P1（必需，阻塞验收）** | 决策区仅在 Overview 渲染（`RunOverview.tsx:123-171`）；选中节点/边/文件/输入时右栏改详情、Overview 不渲染（`RunView.tsx:959-1006`）；编辑/聊天视图与右栏关闭无提示；5s 轮询仅页面可见时（`useRuns.ts:43-54,410-429`） | **用户明确要求主动弹出（2026-12-22 16:04 lead 转达）**：全应用各视图/选中状态下无需操作即全局可见（固定浮层/横幅/弹窗），带可用选项按钮并可直接操作，待决定消除前持续、`cancelled` 即隐、复聚焦立即刷新；与 Overview 同源 `run/decide`、中英文、稳定 `data-testid`、组件测试 + 浏览器 E2E 纳入必需验收；无法实现须标记阻塞并上报，不得缩减范围 | 仓库/客户端可修（全局层组件 + 可见性刷新）；宿主架构阻断时标记阻塞 | T024（必需）、T015 |

---

## 10. 开放问题（OQ）

- **OQ-1（G-1）**：顶层状态流水是否必须两路径逐条等价？本规格的立场：**语义必须等价；审计流水 SHOULD 对齐，允许 `by:"user"` 归因差异**。（等 ds-alt/lead 确认是否本轮统一）
- **OQ-2（G-5）**：写后通知前崩溃是接受并写入已知限制，还是加“先记待发、可重放补发”？
- **OQ-3（G-2/G-3）**：`cancelled` 后的按钮隐藏与提示改写，是否随本轮 minor 一并合入？
- **OQ-4（G-4）**：真实 GUI E2E 由谁执行、DSH Web token 与可用实例由谁提供（需要运行中的 DSH 宿主与已安装本仓库构建）。
- **OQ-5**：`run/decide` 是否需要在未来支持 `note` 的界面输入框？当前 API 支持 `note`，界面不采集（按用户三按钮要求可不做）。
- **OQ-6（R-3/R-7）**：无 live agent 时 `pendingNotice` 仅等下次工具调用；是否要在 `run/decide` 重放（同决定再次提交）时对未消费的通知做一次受控补发？默认倾向：保持“重放不重发”，UI 诚实显示“下次模型调用时看到”，把自动拉起/补发列为限制或后续（T017/T021 决策）。**R-7（G-6）为 P1 正确性缺陷**：无归属 session 的实例不得写入永久不可取的 `pendingNotice`，修复方式由 ds-alt 决定并回传（T025）。
- **OQ-7（R-6，方向已由用户要求关闭）**：用户明确要求主动弹出（2026-12-22 16:04 lead 转达），**全局主动可见提示/弹窗为必需验收**，不再是可选增强，也不得缩减为“仅 Overview 内显示/边界说明”。未定仅为形式细节（浮层/横幅/弹窗、关闭后重现方式、是否同时自动切 Overview），按 plan.md R-6 默认设计执行；若无法实现则标记阻塞并上报（T024）。
- **OQ-8（R-5）**：历史整体 `failed`（旧语义：失败即整体失败）且含未决定 `failed` 步骤的运行，是否视为待决定（可被本次新能力决策），还是统一视为旧终态、不开放决定、只允许用户手改？当前倾向：仅 `waiting` 开放；旧 `failed` 若保留兼容则需明确并测（T023）。
- **OQ-9（R-1）**：`continue` 无可用无条件出边时，规格倾向“不提供/拒绝”；替代方案是定义失败步骤的条件出边续跑语义（需要选 `verdict` 或另设 ask），后者超出本轮范围。
- **OQ-10（R-8/G-7）**：`cancelled` 后在途收尾的精确允许集合——`running`/`waiting` 步骤是否都可收尾到 `done`/`failed`/`skipped`/`waiting`/保留现状；`running→skipped` 是否为合法收尾。默认：按 FR-006/E-14 允许在途停等/收尾与 `skipped`，但只限已派发步骤；待 ds-alt 修复（T026）与 lead 确认。

---

## 11. 参考

- 设计/架构：[plan.md](./plan.md)
- 任务清单（含缺口任务与执行校验）：[tasks.md](./tasks.md)
- 验收矩阵、E2E 步骤与实测记录：[acceptance.md](./acceptance.md)
- 仓库约束：`../../AGENTS.md`
- 外部先例（体例参考，非基线）：`E:\all-agent-workspace\dsh-projects\specs\022-workflow-lite-pause-after\`
- SDD 方法参考：`E:\all-agent-workspace\codex-projects\agv\packages\community-sdd\skills\community-sdd-{specify,plan,tasks}\SKILL.md`

## 12. 复核记录（2026-12-22 17:50–17:56）

- **自动化复核**：go-sdd 17:49–17:50 独立重跑 `tsc --noEmit` exit 0、Biome（1226 files）exit 0、全量 Vitest `149 files / 907 tests` exit 0；go-resume 日志 `final-build.log`（821ms）、`final-tsc.txt`（空）、`final-biome.txt`、`final-vitest.log` 与 `e2e-live-click.log`（**81 项 PASS / 0 FAIL**，隔离临时 DSH Home + headless Chrome）齐全。
- **E2E 覆盖**：Overview 决策卡、隔离实例多失败、历史 `done+failed` 无卡、`cancelled` 隐藏与守卫、live owner + **脚本化假模型**调用 `resume/state` 继续、选中节点与右栏关闭时全局提示出现/操作/隐藏、`focus` 后 3s 内出现。**未覆盖**：编辑/聊天视图、边/文件/输入选中、重启恢复、真实 LLM 与真实宿主会话模型回合；故 SC-008 **只是部分**，不得表述为“真实模型 E2E 通过”。
- **实现限制（必须保留）**：无 live agent 不自动唤醒（只写 `pendingNotice`，等下次工具调用；且不得丢给无归属/永不可取记录）；`notified:true` 仅表示 `steer` 调用被接受，不代表模型已消费或已执行；重放不补发；`stop` 是软停止，不终止已派发子代理/工具/外部进程；多进程不保证；G-5 崩溃窗口仍是已知限制。
- **17:54 新增 P1**：R-7（G-6 无归属 session 的 `pendingNotice` 永不可取）、R-8（G-7 `cancelled` 守卫拦 `waiting` 在途收尾与 `running→skipped`）已由代码行号核对，尚未修复与验收（T025/T026）。
- **验收结论**：不通过/未完成；修复回传后需补测并更新本规格 §9、acceptance.md 与本记录。

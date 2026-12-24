# Tasks 001: 步骤失败微停与用户决策闭环

对应规格：[spec.md](./spec.md)；技术设计：[plan.md](./plan.md)；验收：[acceptance.md](./acceptance.md)。

- 图例：`[x]` = 已实现且有可复现实证；`[ ]` = 未完成/待决策/验收未闭合的缺口（对应 spec §9 G-1..G-7、R-1..R-8 与 [acceptance.md](./acceptance.md) §7）。
- 任务格式沿用 SDD 任务图：`- [ ] T001 [FR-xxx, SC-xxx] 标题 (depends: T000)`；验收行在任务下方缩进列出。
- 基线：`feat/pause-decision-loop` @ `c02f4583b3477bc19196f11ba6dd4cd8d9449178`；2026-12-22 18:27 复核时工作树为 30 个已修改跟踪文件 `+2187 −163` + 新增 `specs/`、`src/client/model/runEvents.ts`、`src/client/ui/run/{RunDecisionsGlobal.tsx,globalCards.ts,globalPoll.ts,runDecisionsGlobal.module.css}`、`tests/cdp-run-decisions.mjs`、`tests/client/{globalPoll.spec.ts,runDecisionsGlobal.spec.ts}`、`tests/host/rpcRun.spec.ts`（未提交/未推送；`pnpm-workspace.yaml` 已不在改动中）。
- 18:22–18:27 复核摘要见 [acceptance.md](./acceptance.md)：go-resume 原始日志 `E:\Temp\wl-*`：全量单测 149 文件 / 915 用例通过（42.02s）、`tsc --noEmit` exit 0、`biome check .` 1226 files exit 0、构建 exit 0、隔离浏览器 E2E **98 PASS / 0 FAIL**（真实 DSH 宿主 + 真实浏览器 + **脚本化假模型**，非真实 LLM；成功场景临时根已删除，失败场景临时根保留）；go-sdd 18:25–18:27 独立复跑 `tsc --noEmit` exit 0、`biome check .`（1229 files，exit 0）、全量 Vitest（149 文件 / 915 用例，41.78s，exit 0）。R-7（G-6 无归属 pendingNotice，T025）与 R-8（G-7 cancelled 守卫拒 waiting/running 收尾与 skipped，T026）**实现已修**：T025 已按验收关闭、T021 随 R-7 关闭；R-8 的 `skipped`/`waiting→failed|skipped` 结合断言仍未补齐（T020/T026 保持未勾选）。R-6 全局层：E2E 已证明 focus 后 264ms（<2.5s 轮询）立即出现，右栏关闭/选中节点场景通过；仍缺编辑/聊天视图、边/文件/输入选中、多实例全局列表的 E2E 及 React DOM 组件测试（T015/T024 未闭合）。G-1 顶层流水、G-5 写后通知窗口、T014 回归断言、T018 部分边界断言、真实模型/重启 E2E 仍未闭合。

## Phase 1: 共享状态与推导（已实现）

- [x] T001 [FR-003, FR-010] 共享决策类型、待决定/已继续推导与 `state.yaml` 校验（`src/shared/runState.ts`）
  - 说明：`DECISION_CHOICES`/`DecisionChoice`/`DECISION_LABELS`；`LOG_EVENTS` 与 `RunLogEntry.choice`；`FailureDecision`、`openFailureDecisions`、`continuedFailure`；`checkLog` 拒绝 `decision` 缺 `node/round/choice`、非枚举 `choice`、非 `decision` 带 `choice`、未知字段。
  - 验收：`(node, round)` 已存在 `decision` 流水则不再列待决定；`choice==='continue'` 时才 `continuedFailure=true`；旧状态文件（无 `choice`）校验通过；合法性/拒绝行为有单测。
  - 证据：`tests/shared/runState.spec.ts`（全量通过，见 T011）；实现 `src/shared/runState.ts:47,51,99,128-168,~511-540`。
- [x] T002 [FR-001, FR-004, FR-005] `runCursor` 待决定阻塞与 `continue` 分支语义（`src/shared/runCursor.ts`） (depends: T001)
  - 说明：`RunCursor.pendingDecisions`；`pendingDecisions = cancelled ? [] : openFailureDecisions(state)`；`blocked = cancelled || pending>0`；失败未继续的步骤只进 frontier 不排 `next`；已继续的失败步骤没有 `verdict`，只取 `when === undefined` 出边；`blocked` 时不展开 frontier、不排 `pinned`/入口/重置步骤。
  - 验收：待决定时 `next=[]`、`pendingDecisions` 含该 `(node, round, ['continue','retry','stop'])`；补一条 `decision(continue)` 后 `next` 只出现无条件出边下游（循环回边按既有规则）；`cancelled` 时 `pendingDecisions=[]`、`next=[]`。
  - 证据：`tests/shared/runCursor.spec.ts:180,186`；实现 `src/shared/runCursor.ts:67,134-136,147-166,180-186,238`。
- [x] T003 [FR-007, FR-012] 新 RPC 契约 `run/decide`（`src/shared/wire.ts`、`src/shared/wire/run.ts`） (depends: T001)
  - 说明：`RunDecideRequest { id, session?, decision:{ node, round, choice, note? } }`；`RunDecideResponse { notified, mtime, replayed? }`；`WORKFLOW_LITE_ENDPOINTS` 与 `WorkflowLiteRpcMap` 注册 `run/decide`。
  - 验收：类型检查引用完整；RPC 端到端用例经 `tests/host/rpcRun.spec.ts` 走真实路由（见 T010）。
  - 证据：`src/shared/wire.ts:249,398`、`src/shared/wire/run.ts:88-110`；`tests/host/rpcRun.spec.ts:133`。

## Phase 2: 工具路径与状态机（已实现）

- [x] T004 [FR-001, FR-005, FR-006] `state.decision` 参数解析、自动微停、决策应用与写入守卫（`src/host/tool/args.ts`、`src/host/tool/schema.ts`、`src/host/runs/runProgress.ts`） (depends: T001, T002)
  - 说明：`statePatchOf` 校验 `decision` 并生成 `DecisionPatch`；`StateReport.pendingDecisions/replayed`；`failureNote` 自动说明；`applyPatch`：`decision` 与 `status/note/log/nodes` 同调用拒绝；待决定期间禁止改整体到 `pending/running/done/failed`、禁止直接改待决定失败步骤、禁止启动其它 `pending/waiting` 步骤、禁止未开始步骤记 `done`、允许在途 `running/waiting` 收尾；`decide()`：重放幂等、改选冲突、记录流水、按 `continue/retry/stop` 改状态，自动置 `waiting` + note（仅空/自动 note 才覆盖）；`retry` 清 `finishedAt/verdict/error/summary/outputs`、保留 `round`；`stop` 置 `cancelled`、删 `note`/`next`。
  - 验收：三种选择的状态转移、守卫的 `invalid_args`/`conflict`、多失败保持 `waiting`、重放不重复改状态、在途收尾放行均有单测断言。
  - 证据：`tests/host/runs.spec.ts:592,724,782,844`（单文件 20 用例通过，见 [acceptance.md](./acceptance.md)）；实现 `runProgress.ts:91,106,305-388,391-404,463-570`。
- [x] T005 [FR-008] 进度/恢复摘要：`pendingDecisions`、`blocked → next=[]`、`hint`（`src/host/runs/prompts.ts`） (depends: T002)
  - 说明：`cursorHint` 增“等用户决定失败怎么办（继续 / 重试 / 停止）：…”；`progressReport` 在 `pendingDecisions>0 || cancelled` 时 `next=[]`，输出 `pendingDecisions`。
  - 验收：失败微停后 `resume` 返回 `pendingDecisions` 且 `next=[]`；提示写明待决定步骤；`continue` 后 `resume` 返回按决定推导的 `next`。
  - 证据：`tests/host/runs.spec.ts:592,782`；实现 `prompts.ts:117-134,170-191`。**残余缺陷 G-3 见 T014**。
- [x] T006 [FR-007, FR-008, FR-009] 画布 RPC 与 `RunEdits.decide`：落盘、重放/冲突、通知与暂存（`src/host/runs/runEdits.ts`、`src/host/runs/service.ts`、`src/host/rpc/run.ts`） (depends: T001, T003, T004)
  - 说明：`service.decide()` → `edits.decide()` → `decideNow()`；无状态路径 `invalid_args`；状态文件缺失 `not_found`、YAML/校验失败 `blocked`；同 `(node,round)` 同 `choice` → `replayed:true, notified:false`（不写盘不通知）；异 `choice`/已 `cancelled`/节点非 `failed`/轮次不符 → `conflict`；未知节点 → `invalid_args`；追加 `decision` 流水（`by:'user'`，带可选 `detail`）；`retry` 清失败痕迹、`stop` 置 `cancelled` 删 `note`/`next`；多失败保持 `waiting` 并更新自动 note（不覆盖自定义 note）、无 waiting 时恢复 `running`；`writeFileAtomic` 失败 `io_error`；`tellDecision` 通知 `record.session ?? session`，投递失败且归属会话存在时按归属入 `pendingNotices: [{to,text}]`（无归属不暂存），`hasPendingNotices`/`takeNotices(session, fits)` 取回。
  - 验收：RPC 集成用例覆盖校验、落盘+通知、重放、改选冲突、通知失败暂存、并发提交只记一条且只通知一次。
  - 证据：`tests/host/rpcRun.spec.ts:163,226`（全文件 4 用例通过）；实现 `runEdits.ts:129-320`、`service.ts:227-229`、`rpc/run.ts:152`。
- [x] T007 [FR-012] 模型指令与两套方言同步（`src/host/runs/skill.ts`、`src/shared/dialect.ts`、`src/host/tool/schema.ts`/`args.ts` 文案） (depends: T004, T006)
  - 说明：`workflow-run-state` skill 增「## 步骤失败：先问用户，再按决定走」及提交示例、幂等/冲突说明、恢复检查；`dialect.ts` 的 DSH 与 portable 两套运行状态说明同步（失败微停、`decision` 流水、`resume` 的 `pendingDecisions`）；工具描述/参数描述同步。
  - 验收：方言编译测试通过（双套文案含 “pendingDecisions” / “decision” / “继续 / 重试 / 停止”）；无新增工具名。
  - 证据：`skill.ts:126-150`；`dialect.ts` diff；全量测试 147 文件通过（含 `tests/shared/dialect.spec.ts`）。

## Phase 3: 画布界面与自动化（实现已写入；验证缺口见 Phase 4）

- [x] T008 [FR-005] 宿主集成测试：失败微停、守卫、`retry`、`continue`、`stop`、并发幂等（`tests/host/runs.spec.ts`） (depends: T004, T005, T006, T007)
  - 验收：`node node_modules/vitest/vitest.mjs run tests/host/runs.spec.ts` → 20 passed；失败微停后 next 空、守卫冲突；在途步骤收尾；continue 仅无条件出边并继续循环；stop 后不再排下一步；并发同一决定只记一条。
  - 证据：本 SDD 实测 2026-12-22 15:44 左右 `Test Files 1 passed (1) / Tests 20 passed (20)`，退出码 0（完整输出见 [acceptance.md](./acceptance.md)）。
- [x] T009 [FR-007] 画布决策区、三个按钮、反馈与中英文案、流水显示（`src/client/ui/run/RunOverview.tsx`、`RunEvent.tsx`、`useRuns.ts`、`i18n/run.ts`、`runOverview.module.css`） (depends: T003, T006)
  - 说明：`RunOverview` 以 `openFailureDecisions(current.lastGood ?? state)` 渲染 `wl-run-decisions` 区块、每项 `wl-run-decision`（`data-node/data-round`，失败说明、三按钮 `wl-run-decide` 带 `data-choice`、后果提示）；`useRuns.decide` 防重入、调用 `run/decide`、按 `replayed/notified/未通知` 反馈、成功与冲突后重读；`RunEvent` 显示 `decision` 事件与选项；i18n 中英文补全。
  - 验收：代码路径与 i18n 键完整；**渲染/点击无自动化断言（G-4 → T015）**；**`cancelled` 后按钮未隐藏（G-2 → T013）**。
  - 证据：实现 `RunOverview.tsx:87,124-167`、`useRuns.ts:583-611`、`i18n/run.ts:82-86,130-137,228+`。
- [x] T010 [FR-007, FR-009] RPC 集成测试：`run/decide` 校验/通知/重放/改选/并发/通知失败（`tests/host/rpcRun.spec.ts`） (depends: T006)
  - 验收：`node node_modules/vitest/vitest.mjs run tests/host/rpcRun.spec.ts` → 5 passed；覆盖参数错误、落盘通知、同决定重放不重复写/不重复通知、改选冲突、交付失败暂存 `pendingNotices`、并发同一决定只通知一次且另一个 `replayed`。
  - 证据：`tests/host/rpcRun.spec.ts:133,163,226,234,304`；18:22 go-resume 日志与 18:25 go-sdd 全量 915 用例通过（T011）。
- [x] T011 [SC-009] 全量回归 `vitest run` (depends: T008, T010)
  - 验收：全量 vitest 退出码 0；当前报告 149 文件 / 915 用例通过。
  - 证据：2026-12-22 18:25–18:27 go-sdd 独立复跑 `149 passed (149)` / `915 passed (915)`，41.78s，exit 0（历史 15:49 147/890 已被取代）；日志见 `E:\Temp\wl-vitest-final.log`（149/915，42.02s）与 [acceptance.md](./acceptance.md)。

## Phase 4: 缺口收口（待办 / 待决策，当前均可独立开工）

- [ ] T012 [SC-011] 统一两条提交路径的整体状态流水（G-1） (depends: T006)
  - 说明：画布 `RunEdits.decideNow` 目前只追加 `decision` 流水（`by:'user'`），不写整体状态变化流水；工具路径经 `recordTop`/`decide` 写整体 `waiting/running/cancelled` 等流水。期望：两路径的状态转移语义保持等价的前提下，至少让可观察的顶层状态变化流水一致（或明确记录“审计允许差异”的决策并关闭本任务）。
  - 验收：在 `tests/host/rpcRun.spec.ts` 或 `tests/host/runs.spec.ts` 断言同一初态、同一选择经两路径后的 `log` 除 `by:'user'` 外等价；或写出并经 lead 确认的有依据豁免（更新 spec §9 G-1）。
  - 证据：当前差异由 ds-alt 说明与代码核对（`runEdits.ts:226-254` 无顶层 log；`runProgress.ts:391-404,541-561` 有顶层 log）；OQ-1。
- [x] T013 [FR-007] `cancelled` 后隐藏决策卡（G-2） (depends: T009)
  - 说明：`RunOverview.tsx:87` 直接 `openFailureDecisions(current.lastGood ?? state)`，`state.status === 'cancelled'` 时因 `openFailureDecisions` 不读 status，仍会渲染其它失败步骤的决策区并可点出必 `conflict` 的按钮；应在 `cancelled` 时渲染空/不渲染（与 `runCursor` 的 `pendingDecisions=[]` 一致）。
  - 验收：为 `cancelled` + 仍有未决定 `failed` 节点构造状态时，决策区不渲染（组件测试或抽取纯函数后单测）；`run/decide` 侧仍返回 `conflict`。
  - 证据：17:50 已修：`RunOverview.tsx` 改用 `pendingFailureDecisions(state, graphFacts(...))`（`isPendingDecisionState` 仅 `waiting`/旧 `failed` 返回待决定；`cancelled`/`done` 为空）；`tests/shared/runState.spec.ts`、`tests/client/runDecisionsGlobal.spec.ts:128` 覆盖；E2E 检查 49–50（`cancelled` 后卡片隐藏、旧记录/UI 无按钮）；`run/decide` 仍 `conflict`。
- [ ] T014 [FR-008] `cancelled` 后 `resume`/进度提示改写（G-3） (depends: T005)
  - 说明：`cursorHint(cursor, 'cancelled')` 当前无 `cancelled` 分支，落入“没有能接着做的步骤：失败的步骤要重做（改回 running）或在决定里重试 / 停止”。应改为“用户已停止 / 整体已取消，不要重试或继续；核对产出后汇报”，且不暗示待决定。
  - 验收：`cursorHint` 在 `status==='cancelled'` 时返回停止文案（不含“重试 / 停止”“要重做”字样）；`resume`/进度摘要测试覆盖；使用本 SDD 已复现的输入（`a` failed 第 1 轮 + `decision(stop)`，整体 `cancelled`）断言新文案。
  - 证据：17:50 复核：**实现已修**——`prompts.ts:89-90` 对 `status === 'cancelled'` 返回“整体已取消：用户已取消这次运行，不要重启或继续任何步骤；核对已完成产出后汇报。”；18:24 再次检索测试（`tests/host`、`tests/shared`、`tests/client`、E2E）仍未找到针对该新文案的 `cursorHint`/`resume` 回归断言。按任务验收“断言新文案”**未闭合**，不勾选。
- [ ] T015 [SC-007, SC-008] 决策区渲染/点击测试 + 真实宿主浏览器 E2E（G-4） (depends: T009, T010)
  - 说明：补齐 `RunOverview` 决策区的组件/交互自动化测试（出现三按钮、在途禁用、点击发 `run/decide`、成功/重放/未通知三态反馈、冲突重读、`decision` 流水可见）；再在真实 DSH Web GUI 上按 [acceptance.md](./acceptance.md) E2E-2/3 走一轮失败→按钮→通知→模型继续、`stop` 分支与重启恢复。
  - 验收：自动化测试文件新/改且 `vitest run <新文件>` 通过；E2E 记录含环境（DSH URL、实例 id、步骤）、点击顺序、模型会话消息、状态文件片段与截图/日志路径；结果追加到 acceptance.md；未通过项如实记。
  - 证据：18:22 复核：`tests/cdp-run-decisions.mjs` 经隔离 DSH 宿主 + headless Chrome 跑通 **98 项（98 PASS / 0 FAIL）**——含 Overview 三按钮/点击反馈/改选冲突/多失败/stop；live owner 真实鼠标点击 retry/stop → 通知进入 mock 请求 → **脚本化假模型**调用 `resume/state` 继续/停止；选中节点与右栏关闭时全局提示、visibility=hidden 抑制、focus 后 264ms 出现；`tests/client/{runDecisionsGlobal,globalPoll}.spec.ts` 覆盖纯函数/轮询控制器。**未闭合**：无 React DOM 组件/交互单测；E2E 为脚本化假模型（非真实 LLM）；未覆盖编辑/聊天视图及边/文件/输入选中；重启恢复无浏览器 E2E。
- [x] T016 [SC-009] 发布前四件套验证：build / typecheck / lint / 全量 test（G-4） (depends: T011)
  - 说明：本 SDD 仅重跑全量 vitest；`build`、`typecheck`、`lint` 仅有 ds-alt 报告。因本机 `pnpm run ...` 会触发 engines 检查自动安装但无 TTY 中止，改用 `node node_modules/.bin/...` 等价入口（见 [acceptance.md](./acceptance.md) 环境说明）：
    - `node node_modules/tsdown/dist/run.mjs` 可能路径不确定时，先看 `node_modules/tsdown/package.json` 的 `bin`，再执行并 `node scripts/notices.mjs --check`；
    - `node node_modules/typescript/bin/tsc --noEmit`；
    - `node node_modules/@biomejs/biome/bin/biome check .`（先看该包 `bin` 入口）；
    - `node node_modules/vitest/vitest.mjs run`。
  - 验收：四项命令实际执行并原样记录退出码与摘要；build 后检查 `git status` 不留下需提交的未预期 `lib/` 变动（`lib/` 是否忽略按 `.gitignore`）；typecheck 对比基线既有错误数（ds-alt 报约 138 个既有无关错误），新增错误必须为 0；lint 对改动文件 0 错误；全量 test 通过。
  - 证据：18:22–18:27 复核：go-resume 原始日志 `E:\Temp/wl-*`——`wl-build-final.log` 构建 exit 0（含 notices 内容未变）、`wl-tsc-final.log` 0 字节/exit 0、`wl-biome-3.log` 1226 files/exit 0、`wl-vitest-final.log` 149 文件 915 用例/exit 0；go-sdd 独立重跑 `tsc --noEmit` exit 0、`biome check .`（1229 files，exit 0）、全量 Vitest（149/915，41.78s，exit 0）。未独立重跑 build；`lib/` 未出现在 `git status`。
- [ ] T017 [FR-009] 写后通知前崩溃窗口：决策并处理（G-5 / OQ-2） (depends: T006)
  - 说明：`RunEdits.decideNow` 先原子写状态再 `tellDecision`；若写成功后在通知前崩溃，决定已生效但通知不发送、也不进 `pendingNotice`，且重放（`replayed:true`）不再补发。方案二选一：(a) 作为已知限制文档化并确认无需实现（更新 spec 风险/R-02）；(b) 改成“先记待发通知（与状态同写或写前）→ 投递 → 清除；重放时若待发未清则补发”，并考虑幂等/重复通知。
  - 验收：选 (a) 则文档明确 + 无测试要求；选 (b) 则新增测试模拟“写入后通知前中断”，重启/重放后通知只补发一次；两者之一写入 acceptance.md 决策记录。
  - 证据：17:50 复核仍未实现补发：`runEdits.ts` 先 `writeFileAtomic` 再 `tellDecision`；重放直接返回不补发；`pendingNotice` 仅记录 `tellDecision` 内的投递失败。已按方案 (a) 在 [acceptance.md](./acceptance.md) §6 记为已知限制；OQ-2 决策待 lead/用户确认，保持未勾选。
- [ ] T018 [FR-005, FR-009] 边界断言补强：多失败/自定义 note/损坏与缺失状态/`stop`+在途 (depends: T004, T006, T008)
  - 说明：spec §7 中标注“代码已读/规则已实现、建议补断言”的路径：E-06（多失败逐一决定及 stop）、E-07（自定义 note 不被自动失败说明覆盖，自动 note 可更新）、E-08/E-09（损坏/非法状态 `blocked`、缺失 `not_found`、未跟踪 `invalid_args`）、E-14（`stop` 时存在 `running` 兄弟：不被改状态、`next=[]`、后续在途结果仍可记录）。
  - 验收：在 `tests/host/runs.spec.ts` 或 `tests/host/rpcRun.spec.ts` 增补至少覆盖 E-06、E-07、E-08/E-09、E-14 的断言并通过；保留通过证据。
  - 证据：18:24 复核：E2E 覆盖多失败 `stop`、双失败逐一与冲突；`rpcRun.spec.ts:234` 覆盖图快照缺失 fail-closed；`runDecisionsGlobal.spec.ts` 覆盖 `cancelled`/done/旧 failed 分类。**仍未闭合**：未找到 E-06 多失败逐一决定后保持 `waiting`、E-07 自定义 `note` 不被覆盖、E-08 损坏 YAML/非法校验、E-09 状态文件缺失/未跟踪实例等专属断言（部分仅由既有验证函数覆盖）。

## Phase 5: 独立评审发现修复（go-review 2026-12-22 15:58 / 17:54 新增 R-7、R-8；ds-alt 执行；18:27 复核）

> 期望设计见 [plan.md](./plan.md) §13；每条修复完成后由 ds-alt 回传改动清单、测试结果与限制，go-sdd 复核并更新本清单与 [acceptance.md](./acceptance.md)。写范围按 ds-alt 声明：`tests/cdp-run-decisions.mjs`、`src/host/runs`、`src/host/rpc`、`src/client/ui/run`、`src/shared` 及对应 tests；specs 仍只由 go-sdd 写。

- [x] T019 [FR-002, FR-004, SC-002] R-1：`continue` 可用性校验与死局消除（`FailureDecision.choices` 按有无无条件出边推导；`decideNow`/`decide` 拒绝无路 `continue`；UI 只渲染可用选项与原因）（go-review 复现 R-1） (depends: T004, T006, T009)
  - 验收：`仅条件边`、`末端无出边` 的失败步骤 `choices` 不含 `continue`；提交 `continue` 被拒绝（`conflict`/`invalid_args`）且状态不变、整体不转 `running`；正常有无条件出边仍 `next` 出现下游（本 SDD 复跑 R1c：`b@1:flow`）；新增/更新 `tests/shared/runCursor.spec.ts`、`tests/host/runs.spec.ts`、`tests/host/rpcRun.spec.ts` 用例通过；UI 测试覆盖按钮数（并入 T015/T022）。证据行：`spec.md` §9.1 R-1；`plan.md` §13 R-1；[acceptance.md](./acceptance.md) §2.4 复跑输出。
  - 证据：17:50：`openFailureDecisions`/`pendingFailureDecisions` 按图事实推导 `continue`（无图事实或无可走无条件出边时不含 `continue`）；`runEdits` 直调与 `runProgress.decide` 拒绝非法 `continue`；`runProgress` 图快照缺失 fail-closed（`rpcRun.spec.ts:234`）；E2E 检查 39–40（终点仅 retry/stop、直调 continue 冲突）；`runState.spec.ts`/`runs.spec.ts` 新增断言通过；全量 907 通过。
- [ ] T020 [FR-006, FR-011, SC-003] R-2：`cancelled` 后迟到 `state` 守卫与在途限制文档化（`applyPatch` `cancelledGuard`；`cancelled` 后禁止改整体/开新步骤，只许在途收尾；强制取消列为宿主限制）（与 T018 相关，见 T018） (depends: T004)
  - 验收：`cancelled` 后 `state` 写 `status: running` 或 `pending→running` → `conflict` 不写盘；在途 `running/waiting→done/failed/skipped` 与 `log/note` 允许；`run/decide` 仍 `conflict`；新增测试通过；spec FR-006/FR-011 限制已写明。证据行：`runProgress.ts:348-389`；`runEdits.ts:184-186,226-229`；`plan.md` §13 R-2/R-8。
  - 证据：18:24 复核：**实现已修**——`runProgress.ts:347-374` 对 `cancelled` 允许 `(running|waiting)` 且状态为不变/`done`/`failed`/`skipped` 的步骤收尾，整体仍不可改；`runs.spec.ts:1153` 覆盖 running→failed/done 与 waiting→done 并断言整体不复活，`:1215` 覆盖新开始/复活终态/改整体冲突。**仍缺**：`waiting→failed|skipped` 与 `running→skipped` 的专属断言（T026）；强制取消/中止仍属限制（`stop` 文案明确“不中止已派发的子代理、工具调用或外部进程”）。
- [x] T021 [FR-008, FR-009, SC-005] R-3：通知边界诚实措辞与 `pendingNotice` 重放/补发策略（OQ-6 决策：默认“重放不重发”，或实现一次性补发）（与 T017 相关） (depends: T006)
  - 验收：live agent 场景 `notified:true` 且只 `steer` 一次；无 live agent 时 `notified:false` + `pendingNotice` 且 UI 文案为“下次模型调用时看到”，不声称已唤醒/已续跑；重放不重复写流水；若做补发测“只补发一次且成功后清 `pendingNotice`”；无 `steer` 时 `takeNotices` 可取回。证据行：`runEdits.ts:175-178,303-315,673-693`；`notice.ts:25-33`；`tool.ts:207`；`plan.md` §13 R-3。
  - 证据：18:24 复核：R-7 修复后关闭。`rpcRun.spec.ts` 现 5 用例（含投递失败暂存、`takeNotices` 取回、同决定并发只通知一次、重放不重复写/通知）；`runs.spec.ts:1048,1072,1087,1110,1125` 覆盖调用者/归属者/无归属三组合、fit 全有或全无、旧字符串迁移；无归属时不写 `pendingNotices`，返回无 `noticeTo`，UI 用 `run.decideNoSession` 诚实提示（中文/英文）。E2E 覆盖 live owner `notified:true`、无 live agent `notified:false`+待发通知、重放 `replayed:true` 不重发、改选冲突。**限制**：`notified:true` 仅证明 `steer` 被接受，不保证模型立即开始/消费；无 live agent 不自动创建/恢复会话；重放不补发（OQ-6 默认）；G-5 窗口仍在；真实模型未验证（E2E-3）。
- [x] T022 [FR-007, SC-007] R-4/G-2：`cancelled` 后隐藏所有决策按钮（与 T013 合并；UI 选择器取消感知；多失败 `stop` 后其余按钮消失）（与 T013/T015 相关） (depends: T009)
  - 验收：`cancelled` + a/b failed + a `stop` → 决策区不渲染（或空），无按钮；后端 `run/decide` 仍 `conflict`；组件/交互测试通过（可与 T015 共用）。
  - 证据：17:50：Overview 与全局层都经 `pendingFailureDecisions`（`cancelled` 为空），E2E 检查 49–50（多失败 stop 后卡片/全局提示消失）；`run/decide` 仍 `conflict`；纯函数单测与 E2E 通过（无独立 React DOM 单测，见 T015/T024）。
- [x] T023 [FR-005, FR-010, SC-006, SC-012] R-5：旧终态兼容（仅待决定态开放决定；旧 `done`/`cancelled` 不列待决定；OQ-8 明确旧整体 `failed` 策略；`openFailureDecisions`/调用点一致；`state.yaml` 仍 v1 不改格式） (depends: T001, T002, T006)
  - 验收：`done`+failed → `pendingDecisions=[]`、无按钮、`run/decide` → `conflict`、不可 `retry` 复活；`cancelled`+failed 同；`waiting`+failed 正常；旧状态 `validateRunState` 仍合法；新增测试通过并记录 OQ-8 决策。证据行：`runState.ts:130-144,352-357`；`runEdits.ts:184-186,245-252`；本 SDD 复跑 R5（`pending=[a]`）。
  - 证据：17:50：`isPendingDecisionState` 仅 `waiting`/旧 `failed` 开放决定；`pendingFailureDecisions` 在 `done`/`cancelled` 为空；`decideNow`/`runProgress.decide` 拒绝非待决定态；`runDecisionsGlobal.spec.ts:128` 覆盖终态排除；`runState.spec.ts` 覆盖旧状态合法性；E2E 检查 53–54（历史 done+failed 无卡片/无全局提示）；**OQ-8 决策：旧整体 `failed` 仍视为待决定（兼容旧版等待处理），`state.yaml` 格式仍 v1**。
- [ ] T024 [FR-007, SC-007, SC-008] R-6（**必需、阻塞验收**；2026-12-22 16:04 lead 转达用户明确要求）：全局主动可见提示/弹窗——应用内任一视图/选中对象/右栏详情/右栏关闭时，存在待决定失败即无需操作主动显示全局提示（固定浮层/横幅/弹窗任选；含实例、步骤、轮次、`error` 摘要、可用选项按钮与可选“查看/跳转”），可直接提交 `run/decide`；待决定消除或 `cancelled` 即消失；复聚焦/可见性变化立即刷新；中英文；与 Overview 同源；组件/交互测试 + `tests/cdp-run-decisions.mjs` 非总览/选中场景 E2E 证据；**不得以“仅 Overview/边界说明”作为交付**（与 T015 相关） (depends: T009, T022)
  - 验收：非总览（编辑/聊天）或选中节点/边/文件/输入/右栏详情/右栏关闭时，失败待决定自动出现全局提示/弹窗并可操作；可用选项按钮提交落盘、反馈、更新/消失；`cancelled` 后不显示；多失败/多实例可达；`visibilitychange`/`focus` 即刷新；存在稳定 `data-testid`（`wl-run-global-decisions`、`wl-run-global-decision`、`wl-run-decide`）；组件测试与浏览器 E2E 记录附于 acceptance；**若无法实现，任务标阻塞并写明原因/证据，不得勾选完成或改判为可选**。
  - 证据：18:24 复核：**全局层已实现**——`src/client/index.ts` 挂载 `RunDecisionsGlobal`（App 级 overlay），`globalPoll.ts` 可见时 2.5s 轮询并在 `focus`/`visibilitychange` 刷新，`globalCards.ts` 用 `pendingFailureDecisions` 同源过滤；98 项 E2E 已含：选中 review 节点（Overview 不渲染）时全局提示自动出现并可点、右栏关闭时全局提示显示并可直接提交 stop、`visibility=hidden` 抑制轮询、右栏关闭 + focus 后 **264ms（<2.5s 轮询）** 出现（证明立即刷新不等轮询）；纯函数/控制器测试（`runDecisionsGlobal.spec.ts` 7、`globalPoll.spec.ts` 9）通过。**未闭合**：无 React DOM 组件/交互测试；E2E 未覆盖编辑/聊天视图、边/文件/输入选中、多实例/多失败全局列表的逐项浏览器交互；全局层/Overview 的行为与文案在多个入口一致性未做 DOM 级断言。任务保持未勾选（部分验收）。
- [x] T025 [FR-008, FR-009, SC-005] R-7（**P1，2026-12-22 17:54 独立审阅**）：无归属 session 实例的 `pendingNotice` 永不可取——`owner = record.session ?? session` 未定义时不得写入不可消费的待发通知；修复归属键与 `takeNotices` 消费匹配（`record.session→instance.bind` 后可按实例取走或明确不写）；返回/文案不得声称“模型下次调用时看到”。 (depends: T006, T021)
  - 验收：无归属（`record.session` 与调用 `session` 均无）提交决定后：不产生永不可取的 `pendingNotice`，返回可辨识未送达状态/文案；`record.session` 与 `session` 任一存在时归属键与 `takeNotices` 一致并可消费；新增主机/RPC 单测覆盖三种归属组合；回传并全量通过。
  - 证据：18:24 复核通过：`runEdits.ts:350-358` 无 target 直接返回 `{notified:false}`（无 `noticeTo`、不写待发），有 target 但投递失败写 `{to,text}` 到 `pendingNotices` 并返回 `noticeTo`；`hasPendingNotices`/`takeNotices(session, fits)` 按 `to===session` 匹配，fits 不通过则一条不取；`store.ts` 读旧字符串 `pendingNotice` 时有归属 session 则迁移为 `{to:session,text}`，无归属丢弃；`runs.spec.ts:1048,1072,1087,1110,1125` 覆盖调用者/归属者、归属优先、两者皆无、fits 全有或全无、旧格式迁移；`useRuns.ts:597-605`/`RunDecisionsGlobal.tsx:100-107` 与 i18n `run.decideNoSession` 诚实提示“这个实例没有可通知的会话，模型重新读取状态文件时才能看到”。RPC 同路径，rpcRun 5 用例通过；全量 149/915 exit 0。
- [ ] T026 [FR-006, FR-011, SC-003] R-8（**P1，2026-12-22 17:54 独立审阅**）：`cancelled` 守卫与 SDD 在途收尾/`skipped` 冲突——`runProgress.ts:348-389` 仅允许 `before==='running'`，须允许已派发在途 `waiting` 步骤收尾（`done/failed/skipped/waiting/不变`）与 `running→skipped`（按 OQ-10），仍拒绝开新步骤/复活终态/改整体；同步更新文案与测试（与 T018 测试补强相关，不作硬依赖以免 Phase 5 选中子图缺依赖）。 (depends: T004, T020)
  - 验收：`cancelled` 后 `waiting→done/failed/skipped` 与 `running→skipped` 被接受并落盘；`pending→running`、`done→running`、整体改 `running` 仍 `conflict`；`run/decide` 仍 `conflict`；补主机集成测试并回传；全量回归 + CLI 校验。
  - 证据：18:24 复核：**实现已修**（`runProgress.ts:358-374` 允许 `running`/`waiting` 收尾到 `done/failed/skipped` 或保持，文案已改为“只允许在途（running / waiting）步骤收尾（done / failed / skipped）或写进度”）；`runs.spec.ts:1153` 仅覆盖 running→failed/done 与 waiting→done，`:1215` 覆盖拒绝路径。**测试未闭合**：缺 `waiting→failed|skipped` 与 `running→skipped` 的专属断言；T026 保持未勾选，待补测后复核。

## 执行顺序（拓扑）

```text
Phase 1: T001 → T002, T003
Phase 2: T001,T002,T003 → T004 → T005, T006 → T007 ; T004,T005,T006,T007 → T008
Phase 3: T003,T006 → T009 ; T006 → T010 ; T008,T010 → T011
Phase 4（可并行，写范围互不重叠的除外）:
  T006 → T012 ; T009 → T013 ; T005 → T014 ; T009,T010 → T015 ; T011 → T016 ;
  T006 → T017 ; T004,T006,T008 → T018
Phase 5（评审修复；ds-alt 主写代码）:
  T004,T006,T009 → T019 ; T004,T018 → T020 ; T006,T017 → T021 ;
  T009,T013 → T022 ; T001,T002,T006 → T023 ; T009,T015,T022 → T024 ;
  T006,T021 → T025 ; T004,T020 → T026
```

- 关键路径（已完成部分）：T001 → T002/T003 → T004 → T006 → T010 → T011。
- 并行批次（18:27 复核后仍未勾选）：{T012, T014, T015, T017, T018, T020, T024, T026}；其中 T015/T024 依赖已完成的 T009/T013/T022，T026 依赖 T004/T018/T020，剩余为覆盖补强与验收闭合。
- 写范围提示（供 lead 调度）：T012/T017 → `src/host/runs/runEdits.ts` + rpc 测试；T013/T015 → `src/client/ui/run/RunOverview.tsx` + 组件测试；T014 → `src/host/runs/prompts.ts` + 测试；T016 → 无源码修改（验证）；T018 → 测试文件。
- Phase 5 写范围重叠提示：R-7 触及 `runEdits.ts`（通知归属/`takeNotices`）；R-8 触及 `runProgress.ts`（`cancelled` 守卫）与测试；R-6 触及 `RunDecisionsGlobal.tsx/globalPoll.ts` 等客户端；建议 ds-alt 按 R-8→R-7→R-6（**必需，全局主动提示**）顺序改并经同一测试批次验证，避免同文件并发写；本清单 T020/T021 重开，T025/T026 新增，修复回传后逐项复核勾选。R-6 为必需阻塞项，无法实现时标阻塞不得标通过。

## 校验（community-sdd CLI）

- 技能加载如实记录：本会话 `skill` 工具拒绝 `community-sdd-tasks`（`Error: Skill "community-sdd-tasks" is not in session "0c0d6a9f-3cf8-48fb-924e-7cacf0b68b8c" scope or has not been explicitly granted.`）；改为直接读包内 `SKILL.md` 并按该包 `community-sdd` CLI 校验。
- 校验命令（2026-12-22 16:0x 落盘 Phase 5 后复跑，项目根 `E:\all-agent-workspace\dsh-projects\external\dsh-workflow-lite`）：
  - `node E:\all-agent-workspace\codex-projects\agv\packages\community-sdd\src\index.js --tasks <本文件> --projectRoot <仓库>` → 退出码 0；解析任务数与依赖/状态见本节末“校验输出摘要”。
  - `node ...\index.js --execution <本文件> --phase "Phase 5: 独立评审发现修复（go-review 2026-12-22 15:58；ds-alt 执行；现状均未修复，勿标通过）" --projectRoot <仓库>` → 选出 T019–T024（全部未完成）；`--phase "Phase 1: 共享状态与推导（已实现）"` → 已完成的 T001–T003 被排除、`tasks=[]`、`hasCycles=false`。
- 校验输出摘要（本 SDD 16:02 复跑）：`--tasks` → `count=24`、`errors=[]`、`warnings=[]`，T001–T011 `completed`、T012–T024 `pending`（依赖解析如 T019←T004,T006,T009；T023←T001,T002,T006；T024←T009,T022）；`--execution --phase "Phase 4: …"` → 退出码 0，tasks=T012–T018（7 项，1 批），`hasCycles=false`；`--execution --phase "Phase 5: …"` → 退出码 0，tasks=T019–T024，`parallelBatches=[["T019","T020","T021","T022","T023"],["T024"]]`，`hasCycles=false`；`--phase "Phase 1: …"` → 退出码 0，tasks=[]（已完成排除），`hasCycles=false`。
- 说明：Phase 5 任务硬依赖只指向已完成任务或同 Phase 内任务（T020↔T018、T021↔T017、T022↔T013/T015 的关联仅写说明，不作硬依赖），避免子集执行时缺前置；Phase 4 硬依赖均为已完成任务。
- 2026-12-22 17:53 更新勾选状态后复跑 CLI：`--tasks` 退出码 0、`count=24`、`diagnostics=null`（无错误/警告）；已完成 T001–T011、T013、T016、T019–T023（18 项），未完成 T012、T014、T015、T017、T018、T024（6 项）；`--execution --phase "Phase 5: …"` 退出码 0，因已完成任务被排除，仅选出未完成的 T024；任务图无环、可解析。Phase 5 标题于 17:50 更新为“R-1..R-5 已修并验证，R-6 部分覆盖”，原 16:07 校验（Phase 5 选中 6 项）为历史记录。
- 2026-12-22 17:56 新增 T025/T026 并重开 T020/T021 后复跑 CLI（`E:\all-agent-workspace\codex-projects\agv\packages\community-sdd\src\index.js`）：`--tasks` 退出码 0、`count=26`、`diagnostics=[]`（0 条）；`completed=T001–T011,T013,T016,T019,T022,T023`（16 项），`pending=T012,T014,T015,T017,T018,T020,T021,T024,T025,T026`（10 项）；`--execution --phase "Phase 5: 独立评审发现修复（…17:56 复核：T019/T022/T023 通过；T020/T021 因新增 P1 重开；T024 部分；新增 T025/T026）"` 退出码 0，`selected=T020,T021,T024,T025,T026`，`orderedIds=T020,T021,T024,T026,T025`，`parallelBatches=[["T020","T021","T024"],["T026","T025"]]`，`hasCycles=false`（首次把 T026 硬依赖 T018 导致 `MISSING_DEPENDENCY_EVIDENCE`；已将 T018 改为说明性关联、移除硬依赖后通过）。
- 2026-12-22 18:31（本次 SDD 18:24 复核更新后）复跑 CLI：`--tasks` 退出码 0、`count=26`、`diagnostics` 空；`completed=T001–T011,T013,T016,T019,T021,T022,T023,T025`（18 项），`pending=T012,T014,T015,T017,T018,T020,T024,T026`（8 项）；`--execution --phase "Phase 5: 独立评审发现修复（go-review 2026-12-22 15:58 / 17:54 新增 R-7、R-8；ds-alt 执行；18:27 复核）"` 退出码 0，`selected=T020,T024,T026`，`orderedIds=T020,T024,T026`，`parallelBatches=[["T020","T024"],["T026"]]`，`hasCycles=false`。命令原始 JSON 位于 `$env:TEMP\sdd-tasks-1824.json`、`$env:TEMP\sdd-exec-1824.json`。

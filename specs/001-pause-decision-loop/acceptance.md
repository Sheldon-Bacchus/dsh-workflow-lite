# Acceptance 001: 步骤失败微停与用户决策闭环 — 验收矩阵、实测证据与 E2E

> 对应：[spec.md](./spec.md) §6/§9/§12、[plan.md](./plan.md) §12/§13、[tasks.md](./tasks.md)。
> 记录时间：2026-12-22 15:40–17:57（Asia/Shanghai）。17:50–17:57 更新：纳入 go-resume 的修复与隔离 E2E 结果、go-sdd 独立复跑，以及 17:54 独立审阅新增的两个 P1（R-7/R-8）——二者**未修复、未验收**；验收结论仍为**未通过/未完成**。
> **证据分级**：`实测（go-sdd）` = 本 SDD 独立执行命令并记录输出；`日志（go-resume）` = 修复方提供的原始日志，本 SDD 已核对摘要与行；`代码静态` = 读文件行号；`未执行` = 尚未执行或仅由假模型/隔离环境覆盖。**修复未复核前不标通过**。

## 1. 环境与基线

- 工作区：`E:\all-agent-workspace\dsh-projects\external\workflow-lite`；目标仓库：`E:\all-agent-workspace\dsh-projects\external\dsh-workflow-lite`（官方仓库，规格目录 `specs/001-pause-decision-loop/` 为本 SDD 新建）。
- 分支/基线：`feat/pause-decision-loop` @ `c02f4583b3477bc19196f11ba6dd4cd8d9449178`。17:50 复核时工作树 25 个已修改跟踪文件 `+1648 −63`；17:55 复核时 `src/client/app/useRuns.ts`、`src/client/i18n/run.ts`、`src/client/index.ts`、`src/client/ui/run/{RunEvent,RunOverview}.tsx`、`runOverview.module.css`、`src/host/rpc/run.ts`、`src/host/runs/{prompts,runEdits,runProgress,service,skill}.ts`、`src/host/tool/{args,schema}.ts`、`src/shared/{dialect,runCursor,runState,wire}.ts`、`src/shared/wire/run.ts`、`tests/host/{history,runs}.spec.ts`、`tests/shared/{runCursor,runState}.spec.ts`、`tests/support/{mock-llm,shots-env}.mjs` 等仍未提交；新增 `src/client/model/runEvents.ts`、`src/client/ui/run/{RunDecisionsGlobal.tsx,globalCards.ts,globalPoll.ts,runDecisionsGlobal.module.css}`、`tests/cdp-run-decisions.mjs`、`tests/client/{globalPoll,runDecisionsGlobal}.spec.ts`、`tests/host/rpcRun.spec.ts` 与 `specs/`。未 commit、未 push；`specs/` 仅由 go-sdd 写。
- 运行环境：Windows；PowerShell；Node `v24.18.0`；Vitest 需 `node --max-old-space-size=6144 node_modules/vitest/vitest.mjs run`（默认堆会 OOM）；`pnpm exec` 等受包管理器 engines/TTY 检查阻断。
- 仓库约束（`AGENTS.md`）：本地优先、非必要不下载；发布前四件套 `build && typecheck && lint && test`；公开接口/工作流 JSON/`state.yaml` 格式/RPC 变更遵循 SemVer（新增能力 → minor）；测试 OOM 时加 `--max-old-space-size`。

## 2. 已执行验证（实测 / 已核对日志）

### 2.1 go-sdd 独立复跑（2026-12-22 17:49–17:50）

| 检查 | 命令（仓库根） | 结果 |
|---|---|---|
| 类型检查 | `node_modules/typescript/bin/tsc --noEmit`（或 `tsc -p tsconfig.build.json`） | 退出码 0，无输出（17:49） |
| Lint | `node_modules/@biomejs/biome/bin/biome check src tests` | 退出码 0，`Checked 1226 files in 640ms. No fixes applied.`（go-resume `final-biome.txt`，go-sdd 复核同结果） |
| 全量单测 | `node --max-old-space-size=6144 node_modules/vitest/vitest.mjs run` | `Test Files 149 passed (149)`、`Tests 907 passed (907)`、退出码 0（go-sdd 17:49 复跑 40.86s；go-resume `tests/runs/final-vitest.log` 17:47:12–17:47:53 40.74s 一致） |
| 目标套件 | `vitest run tests/host/runs.spec.ts tests/host/rpcRun.spec.ts tests/shared/runCursor.spec.ts tests/shared/runState.spec.ts tests/host/history.spec.ts tests/client/runDecisionsGlobal.spec.ts tests/client/globalPoll.spec.ts` | 通过（覆盖：自动微停/推导/守卫/decision；`run/decide` 校验、落盘、通知、重放、改选冲突、待发通知；`continue` 可用性；旧终态；全局卡片/轮询控制器） |

> 说明：`runDecisionsGlobal.spec.ts`（7 用例）与 `globalPoll.spec.ts`（9 用例）是**纯函数/控制器**测试；没有 `RunOverview`/`RunDecisionsGlobal` 的 React DOM 渲染或点击测试（T015/T024 缺口）。

### 2.2 go-resume 构建与四件套日志（`tests/runs/`）

- `final-build.log`（17:47:54）：`✔ Build complete in 890ms`；`final-notices.log`：`写了 THIRD_PARTY_NOTICES.md：916 行，45.7 KiB（内容没变）`。
- `final-tsc.txt`（17:46:58）：0 字节，退出码 0。
- `final-biome.txt`（17:46:58）：1226 files，无修复。
- `final-vitest.log`（17:47:53）：149 文件 / 907 用例全部通过。
- 结论：**构建/类型/Lint/全量测试已有通过日志**（T016 可勾选）；但日志生成时点早于 17:54 后可能的新修复，需在最终修复后复跑。

### 2.3 隔离浏览器 E2E（`tests/runs/e2e-live-click.log`，2026-12-22 17:46:42）

- 命令：`node tests/cdp-run-decisions.mjs`（运行环境：隔离临时 DSH Home + 临时端口 + headless Chrome；**脚本化假模型 / 模拟 live agent**，非真实模型会话）。日志末行：`全部通过（81 项）`；`PASS` 行 81、`FAIL` 行 0；临时根 `tests/runs/decisions-mxyir9tj` 已删除；保存 5 张截图（`decisions-mxyir9tj-01-overview.png` … `-05-final.png`）。
- 覆盖（按检查编号）：1–8 失败种子→整体 `waiting`；9–16 双失败/多失败待决定；17–28 `waiting`/`failed` 推导与 `retry`/`continue`/`stop` 应用语义（含失败步骤保留、无条件出边继续）；29–38 并发/重放/冲突/多失败 `stop`；39–40 末端仅 `retry/stop`、直调 `continue` 冲突；41–48 守卫/在途收尾/取消冲突；49–54 `cancelled` 无待决定、决策卡隐藏、历史 `done+failed` 无卡；55–65 无 live agent `notified:false` + `pendingNotice`、live owner + 脚本控制器 `notified:true`、重放 `replayed:true`、冲突、多失败、选中节点致 Overview 不渲染时**全局提示出现**并可操作；66–76 live 假模型经 `resume/state` 继续与 `continue`；77–81 右栏关闭 + `focus` 后 3 秒内全局提示出现、从提示点 `stop` 生效、提示消失。
- **明确限制**：脚本测试的是**脚本化假模型**（mock session + mock LLM），不能证明真实 LLM 会按决定续跑；`notified:true` 只证明 `steer` 被宿主接口接受，不证明模型消费；`focus` 场景只观察“3 秒内出现”，无法与 2.5 秒轮询区分，**未证明“立即刷新、不等轮询”**。

### 2.4 任务图校验（本 SDD，2026-12-22 17:56，community-sdd CLI）

包：`E:\all-agent-workspace\codex-projects\agv\packages\community-sdd\src\index.js`（`@agv/dsh-community-sdd`）。本会话 `skill` 工具拒绝加载 `community-sdd-*`，改为直接读 SKILL.md 并用 CLI（如实记录）。
- `--tasks specs/001-pause-decision-loop/tasks.md --projectRoot <repo>` → 退出码 0，`count=26`，`diagnostics=[]`；`completed=T001–T011,T013,T016,T019,T022,T023`（16）；`pending=T012,T014,T015,T017,T018,T020,T021,T024,T025,T026`（10）。
- `--execution <tasks> --phase "Phase 5: …（17:56 复核：…）"` → 退出码 0；`selected=T020,T021,T024,T025,T026`；`orderedIds=T020,T021,T024,T026,T025`；`parallelBatches=[["T020","T021","T024"],["T026","T025"]]`；`hasCycles=false`。（首次 T026 硬依赖 T018 触发 `MISSING_DEPENDENCY_EVIDENCE`；已改为说明性关联后通过。）

### 2.5 历史探针（已过期，仅留证）

- 15:59–16:02 本 SDD 对基线（15:47 代码）跑过 44 用例与探针，复现 R-1（`continue` 死局 `next=[]`）、R-5（旧 `done+failed` 被列为待决定）、G-3（`cancelled` hint 误导）。这些缺陷在 17:27 后代码中已修/改写，复跑结果见 §2.1–2.3；旧探针不再代表现状。

## 3. 静态核对（需求 → 实现 → 验证 → 状态）

| 需求 | 实现位置（静态已读） | 自动化/证据 | 状态 |
|---|---|---|---|
| FR-001 失败即微停 | `runProgress.ts` `applyPatch` 自动 `waiting`/`failureNote`；`prompts.ts:170-191`；`skill.ts` | §2.1 full 907；E2E 1–8；`runs.spec` 自动微停 | 通过（正常路径）；旧终态见 R-5（已修） |
| FR-002 三个选项 | `runState.ts:47,51` `DECISION_CHOICES/DECISION_LABELS`；`runState.spec`；`args/schema` | 枚举/校验单测；E2E 39–40 可用子集 | 通过（R-1 已修：无路时不含 `continue`） |
| FR-003 绑定与单次生效 | `openFailureDecisions`/`pendingFailureDecisions`；`runEdits.ts:196-202` 轮次/节点校验；`runProgress.decide` | `runState.spec`、`runs.spec`、`rpcRun.spec`、E2E 9–16/86 冲突 | 通过 |
| FR-004 三种分支语义 | `runCursor.ts:132-166`（`continue` 只走无条件边、循环回边）；`runEdits.ts:218-254`；`runProgress.decide` | E2E 17–28、39–40；`runCursor.spec:180,186`；`runs.spec` | 通过（覆盖有条件/无条件边、终止） |
| FR-005 整体状态/note/多失败 | `runEdits.decideNow` `:184-278`；`runProgress` `:530-560` | E2E 9–16、29–38；`runs.spec` 多失败 | 部分：T018 边界断言（自定义 note、逐一决定保持 waiting）未见专属断言 |
| FR-006 `state` 守卫 | `runProgress.ts:348-389`（`cancelledGuard`）；`decide` 路径 | E2E 41–48；`runs.spec` 守卫/在途 | **部分/冲突**：R-8/G-7 未修——仅允许 `running` 收尾，拒绝 `waiting` 在途收尾与 `running→skipped` |
| FR-007 画布呈现与交互（含全局主动提示，必需） | `RunOverview.tsx`（决策区、三按钮、`pendingFailureDecisions`）；`RunDecisionsGlobal.tsx`（App 级 overlay）、`globalPoll.ts`（2.5s+focus/visibility 刷新）、`globalCards.ts`；`useRuns.ts`；`i18n/run.ts` | 纯函数 `runDecisionsGlobal.spec`/`globalPoll.spec`；E2E 39–40、49–50、57–81（Overview、选中节点、右栏关闭+focus） | **部分**：全局层已实现；`cancelled` 隐藏已有；**无 React DOM 组件/交互测试；E2E 未覆盖编辑/聊天视图、边/文件/输入选中、多实例/多失败全局列表；focus 立即刷新未与轮询区分**（T015/T024） |
| FR-008 通知/恢复/唤醒 | `runEdits.ts:281-345,688-720`（`tellDecision`/`tell`/`takeNotices`）；`notice.ts:25-33`；`tool.ts:207`；`prompts.ts:89-90` | `rpcRun.spec`（投递失败暂存/取回）、E2E 55–76（无 live agent、live 假模型、重放、冲突）、`runState`/`runCursor` hint | **部分**：R-7/G-6 未修（无归属 session 的 `pendingNotice` 永不可取）；真实模型未验证；`stop` 后 hint 已修但缺回归断言（T014）；无 live agent 不唤醒（限制） |
| FR-009 并发/幂等/原子 | `runEdits.ts` core 串行；`:169-182` 幂等/冲突；`writeFileAtomic`；`runCursor.ts:134` | `rpcRun.spec` 并发只写/通知一次、重放；E2E 25–38 | 通过（进程内）；G-5 崩溃窗口为已知限制；多进程不保证 |
| FR-010 持久化/流水/两路径一致 | `runState.ts` 校验 `choice`；`runEdits.ts:200-216`（`by:'user'`）；`runProgress.ts` `recordTop` | `runState.spec`、`rpcRun.spec`、`history.spec` | **部分**：G-1 画布无顶层状态流水（T012/OQ-1）未闭合 |
| FR-011 软编排边界 | `runEdits.ts` stop 仅写 `cancelled`；`runProgress.ts` 守卫；`skill.ts` 文案“不中止已派发…” | 静态 + E2E 50–51 | 边界声明；**R-8 未修**；强制取消仍属宿主限制 |
| FR-012 兼容/方言 | `dialect.ts` 两套文案；`skill.ts`；`tool/schema.ts`/`args.ts` | 全量 149/907 含 `dialect.spec`；`runState.spec` 旧状态校验 | 通过（旧宿主读新 `state.yaml` 未实测） |

## 4. 独立评审发现 R-1..R-8 与复核状态

| ID | 级别 | 现状（代码/证据） | 期望（规格立场） | 状态/任务 |
|---|---|---|---|---|
| R-1 `continue` 死局 | P1 | 已修：`FailureDecision.choices` 按有无无条件出边推导；`decideNow`/`decide` 拒绝非法 `continue`；E2E 39–40；`runs.spec` | 无可用无条件出边时不提供/拒绝 `continue`（只留 retry/stop）并测 | **已修/已验证**（T019 `[x]`） |
| R-2 `cancelled` 后迟到 `state` | P1 | 守卫已加：改整体/开新步骤/复活终态冲突（E2E 50–51）；但**仅允许 `running` 收尾**，`waiting` 在途与 `running→skipped` 被拒 | 状态层拒绝继续，允许在途收尾（FR-006/E-14）；强制取消列为宿主限制 | **部分/重开**：R-8 未修（T020 `[ ]`、T026） |
| R-3 仅 live agent 才主动唤醒 | P1 | `tellDecision` 仅 live agent `steer`，否则 `pendingNotice`；UI 已诚实区分；重放不补发；E2E 55–76（**假模型**） | 诚实文案、重放不重发/或受控补发；不承诺自动拉起会话；无归属不得丢通知 | **部分/重开**：R-7 未修（T021 `[ ]`、T025）；真实模型未验证 |
| R-4 多失败 `stop` 后按钮残留 | P2 | 已修：Overview 与全局层共用 `pendingFailureDecisions`（`cancelled` 为空）；E2E 29–38、49–50 | UI 与 cursor 同源；`cancelled` 后无按钮 | **已修/已验证**（T022 `[x]`） |
| R-5 旧终态追溯 | P2 | 已修：`isPendingDecisionState`/`pendingFailureDecisions`；`done`/`cancelled` 不列待决定；`decide` 拒绝；E2E 53–55 | 仅待决定态开放；旧终态无按钮/冲突 | **已修/已验证**（T023 `[x]`） |
| R-6 全局主动可见提示/弹窗 | **P1 必需** | **已实现**：`RunDecisionsGlobal` 挂载 App 级 overlay，2.5s 轮询 + focus/visibility 刷新，复用 `pendingFailureDecisions`/`run/decide`；Overview 不渲染时（选中节点）全局提示出现可点（E2E 57–76），右栏关闭 + focus 3 秒内出现并可 `stop`（77–81） | 任一视图/选中状态无需操作自动全局可见，含可用选项按钮并可直接提交；待决定消除前持续、`cancelled` 即隐、复聚焦刷新 | **部分验收**（T024 `[ ]`）：编辑/聊天视图、边/文件/输入选中、多实例全局列表无 E2E；无组件测试；focus 立即性未证明；**不是“仅边界说明”而是已实现但覆盖未闭合** |
| R-7 无归属 session 的 `pendingNotice` 永不可取 | **P1** | `runEdits.ts:334,688` `owner = record.session ?? session`；`owner===undefined` 不 `notify` 仍写 `pendingNotice`（`:343-344,697-698`）；`takeNotices(session)` `:705-720` 对 `undefined` 返回 `[]`，且只取 `record.session===session`，故 `record.session===undefined` 写入的记录永不匹配；RPC 仍以“下次模型调用时看到”文案返回 | 无归属不得写入不可消费通知；返回/文案诚实；归属键一致；绑定后可消费或明确拒绝 | **未修复/未验收**（T025 新增） |
| R-8 `cancelled` 守卫与在途收尾/`skipped` 冲突 | **P1** | `runProgress.ts:348-389` 仅允许 `before==='running'`（`:380` 文案“只允许在途（running）步骤收尾”）；`waiting` 收尾与 `running→skipped` 被 `conflict`，与 FR-006/E-14 及 T020 自己的验收文字冲突 | 允许在途 `running`/`waiting` 收尾（含 `skipped`，按 OQ-10），禁止开新/复活/改整体 | **未修复/未验收**（T020 重开、T026 新增） |

## 5. E2E 与验收步骤

| ID | 场景 | 步骤/断言 | 状态 |
|---|---|---|---|
| E2E-0 | 共享推导纯函数 | §2.5 旧探针（复现历史缺陷） | 历史（已被修复取代） |
| E2E-1 | 宿主集成/RPC/共享/客户端控制器自动化 | `vitest run tests/host/runs.spec.ts tests/host/rpcRun.spec.ts tests/shared/runCursor.spec.ts tests/shared/runState.spec.ts tests/host/history.spec.ts tests/client/runDecisionsGlobal.spec.ts tests/client/globalPoll.spec.ts`（计入全量 907） | **通过（go-sdd 17:49 全量 149/907）** |
| E2E-2 | 隔离浏览器 E2E（真实宿主页面 + 假模型） | `tests/cdp-run-decisions.mjs`：临时 DSH Home/端口、headless Chrome、脚本化假模型；结果 81 PASS / 0 FAIL，5 张截图，临时根已删（§2.3） | **通过（限定为隔离/假模型）**；覆盖列表见 §2.3，缺口见 §6 |
| E2E-3 | 真实 DSH Web GUI + 真实模型会话 | 在运行中的真实 DSH 会话触发步骤失败 → 点按钮 → **真实 LLM** 按决定调用 `resume`/`state`/工具并落地结果；核对 `state.yaml`、`notified` 与模型消息 | **未执行**（只能用真实模型，不能用 mock 替代） |
| E2E-4 | 重启恢复 | 待决定/已继续/已取消/重试后重启 DSH 或插件，`resume`/progress 返回 `pendingDecisions`、`next` 与 hint；确认状态文件持久化 | **未执行** |
| E2E-5 | 边界/兼容 | 多失败逐一决定保持 `waiting`；自定义 `note` 不被覆盖；损坏/非法/缺失状态 `blocked`/`not_found`；`stop` + 在途兄弟（`waiting` 收尾、`running→skipped`）；无归属 session 通知；旧 `done+failed` 无待决定 | **部分**：E2E 覆盖多失败/旧终态/守卫冲突；T018 专属断言与 R-7/R-8 未覆盖 |
| E2E-6 | 发布前四件套 | `build`（tsdown + notices）、`typecheck`（tsc --noEmit）、`lint`（biome check）、`test`（全量 vitest） | **通过（日志）**：build 890ms、tsc 空/exit 0、biome 1226 files、vitest 149/907（§2.2）；最终修复后需重跑 |
| E2E-7 | 全局主动提示/弹窗（必需，T024） | 编辑/聊天视图、选中节点/边/文件/输入、右栏详情/关闭等状态下触发待决定 → 全局提示/弹窗自动出现并可操作；切换页面/回前台立即刷新；多实例可达 | **部分**：E2E 73–81 覆盖选中节点（Overview 不渲染）与右栏关闭+focus 3s 内；**未覆盖编辑/聊天、边/文件/输入、多实例/多失败全局列表；无 React DOM 组件测试；立即刷新未与 2.5s 轮询区分** |

## 6. 未验证 / 限制（明确不承诺）

1. **真实模型未验证**：E2E 全部为**脚本化假模型/模拟 live agent**；`notified:true` 只表示宿主接受 `steer`，不表示模型已唤醒、已消费或已续跑；不得声称真实 LLM E2E 通过。
2. **无 live agent 不自动唤醒**：只写 `pendingNotice`，等下次工具调用 `takeNotices` 带出；不自动创建/恢复会话；不保证及时消费；重放不补发（OQ-6）。
3. **R-7/P1 未修**：无归属 session 的实例（`record.session` 未绑定且调用未传 `session`）提交决定后写入的 `pendingNotice` 永不可取；即使之后绑定/带 session 传入也因匹配 `record.session===session` 而无法取回；UI/返回仍可能称“下次模型调用时看到”。
4. **`stop` 不强制取消**：`cancelled` 只改状态并通知模型，不终止已派发的子代理/工具调用/外部进程；宿主是否立即中断模型回合不在本仓库保证（FR-011；文案已明示）。
5. **R-8/P1 未修**：`cancelled` 守卫目前仅允许 `running` 步骤收尾；在途 `waiting` 步骤收尾（如用户要求等待的步骤结果）与 `running→skipped` 会被 `conflict`，与规格 FR-006/E-14 冲突（OQ-10 待 lead 确认精确集合）。
6. **全局主动提示覆盖缺口（R-6/T024）**：无 React DOM 组件/交互测试；隔离 E2E 未覆盖编辑/聊天视图、边/文件/输入选中、多实例/多失败全局列表的逐项操作；`focus` 立即刷新仅以“3 秒内出现”间接观察（2.5s 轮询也能满足）。
7. **G-1 未闭合**：画布 `decideNow` 只追加 `decision` 流水（`by:'user'`），不追加整体状态流水；工具路径经 `recordTop` 追加；顶层审计流水不一致（OQ-1）。
8. **T014 回归断言缺失**：`prompts.ts:89-90` 的 `cancelled` 专用 hint 已实现，但未找到针对该新文案的专属测试。
9. **G-5 崩溃窗口**：状态写成功后、通知前进程崩溃 → 决定生效、通知丢失且重放不补发；按已知限制记录（OQ-2/T017）。
10. **多进程并发不保证**：仅进程内按实例串行；多进程同时写同一状态文件或用户手改文件超出保证（R-06）。
11. **旧宿主兼容未实测**：`state.yaml` 新增 `decision`/`choice` 的旧版宿主读取未在旧宿主实测（R-07）；`note` 输入 UI 不采集（OQ-5）。
12. **测试环境**：默认 Vitest 堆内存不足需 `--max-old-space-size=6144`；`pnpm exec` 可能被 engines/TTY 检查阻断，需用 `node_modules` 直接入口。

## 7. 验收结论（截至 2026-12-22 17:57）

- 规格/设计/任务/验收四份 SDD 文档已在 `specs/001-pause-decision-loop/` 并过 `community-sdd` CLI：`count=26`、`diagnostics=[]`；`--execution` Phase 5 选出 `T020,T021,T024,T025,T026`（无环、两批）。
- **已核对通过**：go-sdd 独立复跑 `tsc --noEmit` exit 0、biome 1226 files exit 0、全量 Vitest 149 文件/907 用例 exit 0；go-resume 日志 build 890ms、tsc 空、biome 无修复、vitest 149/907、隔离浏览器 E2E 81 PASS / 0 FAIL（**假模型**）。R-1、R-4、R-5 已修复并有自动化/E2E 证据；R-6 全局层已实现但仅部分覆盖。
- **验收未完成/不通过**，阻塞项：
  - **R-7（P1，T025）**：无归属 session 的 `pendingNotice` 永不可取——未修复；
  - **R-8（P1，T026；T020 重开）**：`cancelled` 守卫拒绝 `waiting` 在途收尾与 `running→skipped`，与 FR-006/E-14 冲突——未修复；
  - **R-6（P1 必需，T024）**：全局提示覆盖未闭合（编辑/聊天、边/文件/输入、多实例/多失败；无 React DOM 组件测试；focus 立即性未证明）；
  - **R-3（T021 重开）**、**G-1（T012）**、**T014 回归断言**、**T018 边界断言**、**E2E-3 真实模型**、**E2E-4 重启恢复**未闭合；G-5/多进程/强制取消/旧宿主兼容为已声明限制。
- 待 ds-alt 修复 R-7/R-8 与补 R-6 覆盖后，按 §2 命令复跑并更新本文件与 tasks 勾选；**在真实模型与剩余 P1 关闭前不得宣称“验收通过”或“真实 LLM 已续跑”**。

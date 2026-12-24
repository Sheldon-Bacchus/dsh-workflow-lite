# 工作交接：失败决策与微停续跑

## 用户目标与约束

在官方 workflow-lite 实现检查失败时主动询问，提供继续、重试、停止按钮并接通续跑；编写 SDD，检查本地分支和上游同步，向上游反馈需求，参考先前工作流项目。用户明确要求子代理使用 OpenCode Go 的 DeepSeek，不要擅自启动其他模型。用户因长时间、多轮代理和 token 消耗失控，已停止相关子代理；继续前应先控制范围及成本，不要自动重启代理。

## 仓库与分支

- 官方源码：`E:\all-agent-workspace\dsh-projects\external\dsh-workflow-lite`。
- 当前功能分支：`feat/pause-decision-loop`，基于上游 `c02f458`（0.15.0）。本地 `main` 已快进到该提交；之前核查时它比 `origin/main` 领先 24 个提交。
- 不要混淆另一独立工作区 `E:\all-agent-workspace\dsh-projects\external\workflow-lite` 及其 science-galaxy fork；不要修改该线。
- 功能分支存在大量未提交、未跟踪改动；没有提交、推送、删除分支。其他分支尚未完成处置，尤其端口相关分支含未合并工作，不要擅自删除、重置或强推。
- 用户停止代理后，最后一次工作树的确切状态及停止瞬间写入是否完成尚未复核；操作前先运行 `git status -sb`、`git diff --stat`、`git diff --check`，阅读差异并保留现有改动。

## 已有成果与边界

- 实现涉及失败后 `waiting`、结构化决定、`run/decide`、继续/重试/停止状态处理、运行视图按钮、全局提示和通知。具体以当前未提交代码为准。
- SDD 位于 `specs/001-pause-decision-loop/`：`spec.md`、`plan.md`、`tasks.md`、`acceptance.md`。最后一次验收记录不能假设与停止时代码一致，需核对。
- [上游 issue #13](https://github.com/xiaoso456/dsh-workflow-lite/issues/13) 已创建；[补充评论](https://github.com/xiaoso456/dsh-workflow-lite/issues/13#issuecomment-7941967812) 说明按钮及实例绑定需求。
- 状态管理是软编排。无 live agent 时不能保证自动唤醒；`stop` 不会强制终止已派发的子代理、工具或外部进程。不要把通知投递或假模型通过等同于真实模型必然续跑。
- SDD 子代理尝试调用适用技能时被宿主拒绝；它读取了本地技能手册和调用 community-sdd CLI 作为参考，不能说技能加载成功。

## 测试证据（历史快照，不代表中断后最新工作树）

Go DS 报告上一轮 `tsc`、Biome、build 通过；Vitest 为 149 文件 / 915 测试通过；隔离浏览器 E2E 为 98 项通过，日志分别在 `E:\Temp\wl-vitest-final.log`、`E:\Temp\wl-e2e-6.log` 等。E2E 包含真实浏览器点击与脚本化假模型通过真实工具调用续步，并非真实 LLM 验证。编辑、聊天视图等覆盖仍有缺口。不要把这些旧结果当作当前最新状态已通过。

## 最后独立评审及未完成事项

最近只读复审确认先前无归属实例通知和取消后在途步骤收尾的主要路径已修，但发现：

1. **P1：会话迁移丢通知。** 通知按 `pendingNotices[].to` 固定目标；实例由会话 A 绑定/恢复到 B 时，待发通知可能仍指向 A，B 取不到。需检查 `src/host/runs/runSetup.ts` 的 bind/resume 与 `src/host/runs/runEdits.ts` 的通知消费，补跨会话迁移测试。
2. **P1：通知本身超过输出上限时可能永久阻塞。** 当前容量判断可能全部不取，后续调用反复超限。应设计可靠、有界且不丢消息的投递方式，测试小容量、多个通知和中文 UTF-8 字节计量。相关路径 `src/host/tool/tool.ts` 与 `src/host/runs/runEdits.ts`。
3. SDD 中取消后 `running/waiting` 的收尾语义和任务勾选、测试计数需与最终实现和实际证据统一。

上述两项已交 Go DS 修复，但用户随后停止所有相关子代理，**是否写入或修好未知**。不要直接重新做，先检查现状、差异和可能的副作用。停止时任务树为暂停状态。

## 续接建议

先询问或明确约定时间/token预算及最小交付范围；先只读审查现有工作树并核实两个问题，按需要做最小修复及定向测试，再统一 SDD；确有必要再做完整测试或浏览器测试。未经用户明确要求，不提交、推送、删除分支，也不自动启动代理。
/**
 * dsh-workflow-lite — 运行状态界面之间的小事件名（纯常量，不碰 DOM）。
 *
 * 决定提交后（总览卡片、全局提示等任何界面）在 window 上广播；
 * 全局待决定提示收到后立即刷新，不等轮询周期。
 * @module @xiaoso/dsh-workflow-lite/client/model/runEvents
 */

/** 决定已提交（任意界面）时在 window 上广播的事件名；全局提示监听到后立即刷新。 */
export const RUN_DECIDED_EVENT = 'workflow-lite:run-decided'

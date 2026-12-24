/**
 * dsh-workflow-lite — 全局待决定提示的刷新控制器（纯逻辑，可单测）。
 *
 * 轮询 `run/list` 找出可能带待决定失败的实例，再按 mtime 增量 `run/load`；
 * 页面可见时才周期轮询；窗口重新聚焦、页面回到前台、或任意界面刚提交过决定时
 * 立即刷新，不等轮询周期。
 *
 * @module @xiaoso/dsh-workflow-lite/client/ui/run/globalPoll
 */

import type { InstanceView } from '../../../shared/runState.ts'
import { RUN_DECIDED_EVENT } from '../../model/runEvents.ts'
import type { WorkflowLiteRpc } from '../../rpc.ts'
import { isDecisionCandidate } from './globalCards.ts'

/** 决定已提交（任意界面）时在 window 上广播的事件名；全局提示监听到后立即刷新。 */
export { RUN_DECIDED_EVENT }

/** 轮询间隔；聚焦/回到前台会立即刷新，不等这个周期。 */
export const GLOBAL_POLL_MS = 2500

/** 页面环境里控制器用到的最小面；默认取 window/document，单测可替身。 */
export interface PollWindow {
  readonly document?: PollDocument
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
  setInterval(handler: () => void, ms: number): unknown
  clearInterval(handle: unknown): void
}

/** 页面可见性来源。 */
export interface PollDocument {
  readonly visibilityState: string
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
}

/** 控制器选项。 */
export interface GlobalPollOptions {
  rpc: Pick<WorkflowLiteRpc, 'call'>
  /** 视图集合有变化时回调；相同引用不回调。 */
  onViews(views: Record<string, InstanceView>): void
  /** 页面环境；不给时尝试取全局 window，取不到就只响应手动 refresh。 */
  host?: PollWindow
  /** 轮询间隔，默认 GLOBAL_POLL_MS。 */
  pollMs?: number
  /** 决定提交广播事件名，默认 RUN_DECIDED_EVENT。 */
  decidedEvent?: string
}

/** 启动/停止、手动刷新。 */
export interface GlobalPoll {
  /** 首次立即刷新、注册周期与聚焦/可见性/决定广播监听；重复调用无副作用。 */
  start(): void
  /** 停止周期与监听；之后手动 refresh 不再回调 onViews。 */
  stop(): void
  /** 刷新一次；force 为 true 时跳过 mtime 增量。 */
  refresh(force?: boolean): Promise<void>
}

function defaultHost(): PollWindow | undefined {
  if (typeof window === 'undefined' || typeof document === 'undefined') return undefined
  return window as unknown as PollWindow
}

/**
 * 创建全局提示刷新控制器。
 * @param options - RPC、回调与可选页面环境。
 * @returns 控制器；调用 start() 后才开始轮询和监听。
 */
export function createGlobalPoll(options: GlobalPollOptions): GlobalPoll {
  const { rpc, onViews } = options
  const decidedEvent = options.decidedEvent ?? RUN_DECIDED_EVENT
  const pollMs = options.pollMs ?? GLOBAL_POLL_MS

  let views: Record<string, InstanceView> = {}
  let started = false
  let stopped = false
  let busy = false
  let again = false
  let againForce = false

  let host: PollWindow | undefined
  let timer: unknown
  let onFocus: (() => void) | undefined
  let onVisibility: (() => void) | undefined
  let onDecided: (() => void) | undefined

  const refresh = async (force = false): Promise<void> => {
    if (stopped) return
    if (busy) {
      again = true
      againForce = againForce || force
      return
    }
    busy = true
    try {
      let needForce = force
      do {
        again = false
        const useForce = needForce || againForce
        needForce = false
        againForce = false
        const listed = await rpc.call('run/list', { all: true })
        const known = views
        const candidates = listed.instances.filter(
          (summary) =>
            summary.statePath !== undefined &&
            summary.statePath !== '' &&
            isDecisionCandidate(summary.status),
        )
        const loaded = await Promise.all(
          candidates.map(async (summary) => {
            const cached = known[summary.id]
            try {
              const response = await rpc.call('run/load', {
                id: summary.id,
                ...(useForce || cached === undefined ? {} : { since: cached.mtime }),
              })
              if ('unchanged' in response) {
                return cached === undefined ? null : ([summary.id, cached] as const)
              }
              return [summary.id, response] as const
            } catch {
              // 单个实例读失败：保留上次读到的样子，等下一轮回读。
              return cached === undefined ? null : ([summary.id, cached] as const)
            }
          }),
        )
        const next: Record<string, InstanceView> = {}
        for (const entry of loaded) {
          if (entry !== null) next[entry[0]] = entry[1]
        }
        const previous = views
        const keys = Object.keys(next)
        const same =
          keys.length === Object.keys(previous).length &&
          keys.every((key) => previous[key] === next[key])
        views = next
        if (!same && !stopped) onViews(next)
      } while (again)
    } catch {
      // 列表暂时取不到（连接断开等）：保留已显示的提示，等下一次刷新。
    } finally {
      busy = false
      if (again) {
        again = false
        const queued = againForce
        againForce = false
        void refresh(queued)
      }
    }
  }

  const start = (): void => {
    if (started) return
    started = true
    stopped = false
    host = options.host ?? defaultHost()
    if (host !== undefined) {
      onFocus = () => {
        void refresh(true)
      }
      onVisibility = () => {
        if (host?.document?.visibilityState === 'visible') void refresh(true)
      }
      onDecided = () => {
        void refresh(true)
      }
      timer = host.setInterval(() => {
        if (host?.document !== undefined && host.document.visibilityState !== 'visible') return
        void refresh(false)
      }, pollMs)
      host.addEventListener('focus', onFocus)
      host.addEventListener(decidedEvent, onDecided)
      host.document?.addEventListener('visibilitychange', onVisibility)
    }
    void refresh(true)
  }

  const stop = (): void => {
    started = false
    stopped = true
    if (host !== undefined) {
      host.clearInterval(timer)
      if (onFocus !== undefined) host.removeEventListener('focus', onFocus)
      if (onDecided !== undefined) host.removeEventListener(decidedEvent, onDecided)
      if (onVisibility !== undefined)
        host.document?.removeEventListener('visibilitychange', onVisibility)
    }
    host = undefined
    timer = undefined
    onFocus = undefined
    onVisibility = undefined
    onDecided = undefined
  }

  return { start, stop, refresh }
}

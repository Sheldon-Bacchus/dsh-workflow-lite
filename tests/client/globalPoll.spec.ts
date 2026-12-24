/**
 * `src/client/ui/run/globalPoll.ts`：全局待决定提示刷新控制器。
 * 覆盖：启动立即刷新、可见性门控的周期轮询、focus / visibilitychange / 决定广播即时刷新、
 * 增量 since、并发合并（force 不丢）、stop 后不再回调、失败保留旧视图。
 */

import { describe, expect, it } from 'vitest'
import type { WorkflowLiteRpc } from '../../src/client/rpc.ts'
import {
  createGlobalPoll,
  GLOBAL_POLL_MS,
  type PollDocument,
  type PollWindow,
  RUN_DECIDED_EVENT,
} from '../../src/client/ui/run/globalPoll.ts'
import {
  type InstanceSummary,
  type InstanceView,
  initialRunState,
} from '../../src/shared/runState.ts'

const NOW = '2026-10-02T14:30:00+08:00'

type Listener = () => void

class FakeDocument implements PollDocument {
  visibilityState = 'visible'
  private readonly listeners = new Map<string, Set<Listener>>()

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type)
    if (set === undefined) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener)
  }

  fire(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener()
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0
  }
}

class FakeWindow implements PollWindow {
  readonly document = new FakeDocument()
  private readonly listeners = new Map<string, Set<Listener>>()
  interval: { handler: Listener; ms: number } | undefined
  setIntervalCalls = 0
  clearIntervalCalls = 0

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type)
    if (set === undefined) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(listener)
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener)
  }

  fire(type: string): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener()
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0
  }

  setInterval(handler: Listener, ms: number): unknown {
    this.setIntervalCalls += 1
    this.interval = { handler, ms }
    return 1
  }

  clearInterval(handle: unknown): void {
    if (handle === 1) {
      this.clearIntervalCalls += 1
      this.interval = undefined
    }
  }

  /** 手动触发一次周期轮询。 */
  tick(): void {
    this.interval?.handler()
  }
}

interface RpcCall {
  endpoint: string
  args: Record<string, unknown>
}

type Handler = (args: Record<string, unknown>) => unknown | Promise<unknown>

class FakeRpc {
  readonly calls: RpcCall[] = []
  readonly handlers = new Map<string, Handler>()

  on(endpoint: string, handler: Handler): this {
    this.handlers.set(endpoint, handler)
    return this
  }

  async call(endpoint: string, args: Record<string, unknown>): Promise<unknown> {
    this.calls.push({ endpoint, args })
    const handler = this.handlers.get(endpoint)
    if (handler === undefined) throw new Error(`unexpected rpc ${endpoint}`)
    return await handler(args)
  }

  count(endpoint: string): number {
    return this.calls.filter((c) => c.endpoint === endpoint).length
  }

  listCalls(): RpcCall[] {
    return this.calls.filter((c) => c.endpoint === 'run/load')
  }

  asRpc(): Pick<WorkflowLiteRpc, 'call'> {
    return this as unknown as Pick<WorkflowLiteRpc, 'call'>
  }
}

function summary(id: string, status: string, statePath?: string): InstanceSummary {
  return {
    id,
    workflow: 'wf',
    mode: 'subagent',
    ...(statePath === '' ? {} : { statePath: statePath ?? `/data/${id}/state.yaml` }),
    createdAt: 0,
    current: false,
    status,
  } as unknown as InstanceSummary
}

function view(id: string, mtime: number): InstanceView {
  return {
    summary: summary(id, 'waiting'),
    document: { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } },
    state: initialRunState({
      instance: id,
      workflow: 'wf',
      plan: 'plan-1',
      graph: '/data/graph.json',
      mode: 'subagent',
      now: NOW,
      steps: [],
    }),
    issues: [],
    mtime,
    files: {},
    answers: {},
  } as unknown as InstanceView
}

async function flush(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve()
}

interface Harness {
  host: FakeWindow
  rpc: FakeRpc
  delivered: Record<string, InstanceView>[]
}

function harness(): Harness {
  return { host: new FakeWindow(), rpc: new FakeRpc(), delivered: [] }
}

function setup(h: Harness, pollMs?: number) {
  return createGlobalPoll({
    rpc: h.rpc.asRpc(),
    onViews: (views) => h.delivered.push(views),
    host: h.host,
    ...(pollMs === undefined ? {} : { pollMs }),
  })
}

describe('createGlobalPoll', () => {
  it('启动立即刷新：只读候选状态的实例，给 onViews 一份视图', async () => {
    const h = harness()
    h.rpc.on('run/list', () => ({
      instances: [
        summary('w', 'waiting'),
        summary('f', 'failed'),
        summary('r', 'running'),
        summary('d', 'done'),
        summary('c', 'cancelled'),
        summary('nostate', 'waiting', ''),
      ],
    }))
    h.rpc.on('run/load', (args) => {
      const id = String(args.id)
      return view(id, id === 'f' ? 7 : 3)
    })
    const poll = setup(h)
    poll.start()
    await flush()
    expect(h.rpc.count('run/list')).toBe(1)
    const loads = h.rpc.listCalls()
    expect(loads.map((c) => c.args.id).sort()).toEqual(['f', 'w'])
    expect(loads.some((c) => 'since' in c.args)).toBe(false)
    expect(h.delivered).toHaveLength(1)
    expect(Object.keys(h.delivered[0] ?? {}).sort()).toEqual(['f', 'w'])
    expect(h.host.setIntervalCalls).toBe(1)
    expect(h.host.interval?.ms).toBe(GLOBAL_POLL_MS)
    poll.stop()
  })

  it('周期轮询只在页面可见时跑，并用 since 增量读；unchanged 不重复回调', async () => {
    const h = harness()
    let current = [summary('a', 'waiting')]
    h.rpc.on('run/list', () => ({ instances: current }))
    h.rpc.on('run/load', (args) =>
      'since' in args && args.since === 3 ? { unchanged: true, mtime: 3 } : view('a', 3),
    )
    const poll = setup(h, 1000)
    poll.start()
    await flush()
    expect(h.rpc.count('run/load')).toBe(1)
    expect(h.delivered).toHaveLength(1)

    h.host.tick()
    await flush()
    expect(h.rpc.count('run/list')).toBe(2)
    expect(h.rpc.listCalls()[1]?.args).toEqual({ id: 'a', since: 3 })
    expect(h.delivered).toHaveLength(1)

    h.host.document.visibilityState = 'hidden'
    h.host.tick()
    await flush()
    expect(h.rpc.count('run/list')).toBe(2)

    h.host.document.visibilityState = 'visible'
    h.host.tick()
    await flush()
    expect(h.rpc.count('run/list')).toBe(3)

    // 实例不再处于候选状态：已显示的卡片移除（回调空集合）。
    current = []
    h.host.tick()
    await flush()
    expect(h.delivered.at(-1)).toEqual({})
    poll.stop()
  })

  it('窗口重新聚焦立即刷新（force，不带 since），不等周期', async () => {
    const h = harness()
    h.rpc.on('run/list', () => ({ instances: [summary('a', 'waiting')] }))
    h.rpc.on('run/load', () => view('a', 3))
    const poll = setup(h)
    poll.start()
    await flush()
    expect(h.rpc.count('run/list')).toBe(1)

    h.host.fire('focus')
    await flush()
    expect(h.rpc.count('run/list')).toBe(2)
    // force：即便有缓存也重新带全量读。
    expect(h.rpc.listCalls()[1]?.args).toEqual({ id: 'a' })
    poll.stop()
  })

  it('visibilitychange：回到 visible 立即刷新，隐藏不刷', async () => {
    const h = harness()
    h.rpc.on('run/list', () => ({ instances: [] }))
    const poll = setup(h)
    poll.start()
    await flush()
    expect(h.rpc.count('run/list')).toBe(1)

    h.host.document.visibilityState = 'hidden'
    h.host.document.fire('visibilitychange')
    await flush()
    expect(h.rpc.count('run/list')).toBe(1)

    h.host.document.visibilityState = 'visible'
    h.host.document.fire('visibilitychange')
    await flush()
    expect(h.rpc.count('run/list')).toBe(2)
    poll.stop()
  })

  it('决定提交广播（任意界面）立即刷新，不等周期', async () => {
    const h = harness()
    h.rpc.on('run/list', () => ({ instances: [summary('a', 'waiting')] }))
    h.rpc.on('run/load', () => view('a', 3))
    const poll = setup(h)
    poll.start()
    await flush()
    expect(h.rpc.count('run/list')).toBe(1)

    h.host.fire(RUN_DECIDED_EVENT)
    await flush()
    expect(h.rpc.count('run/list')).toBe(2)
    poll.stop()
  })

  it('并发刷新合并：busy 期间的 refresh 排队，force 不丢', async () => {
    const h = harness()
    let release: (() => void) | undefined
    let listCount = 0
    h.rpc.on('run/list', async () => {
      listCount += 1
      if (listCount === 1) {
        await new Promise<void>((resolve) => {
          release = resolve
        })
      }
      return { instances: [summary('a', 'waiting')] }
    })
    h.rpc.on('run/load', (args) => ('since' in args ? { unchanged: true, mtime: 3 } : view('a', 3)))
    const poll = setup(h)
    poll.start()
    await flush()
    expect(h.rpc.count('run/list')).toBe(1)

    // 第一次还在等：两次调用都排队，第二次带 force。
    const queuedPlain = poll.refresh(false)
    const queuedForce = poll.refresh(true)
    release?.()
    await Promise.all([queuedPlain, queuedForce])
    await flush()
    expect(h.rpc.count('run/list')).toBe(2)
    expect(h.rpc.listCalls().at(-1)?.args).toEqual({ id: 'a' })
    expect(h.delivered.length).toBeGreaterThanOrEqual(1)
    poll.stop()
  })

  it('stop 后：周期/聚焦/广播不再触发，进行中的结果不再回调；start 幂等', async () => {
    const h = harness()
    let first = true
    let release: (() => void) | undefined
    h.rpc.on('run/list', async () => {
      if (first) {
        first = false
        await new Promise<void>((resolve) => {
          release = resolve
        })
      }
      return { instances: [summary('a', 'waiting')] }
    })
    h.rpc.on('run/load', () => view('a', 3))
    const poll = setup(h)
    poll.start()
    poll.start()
    expect(h.host.setIntervalCalls).toBe(1)
    expect(h.host.listenerCount('focus')).toBe(1)
    expect(h.host.listenerCount(RUN_DECIDED_EVENT)).toBe(1)
    expect(h.host.document.listenerCount('visibilitychange')).toBe(1)

    poll.stop()
    expect(h.host.interval).toBeUndefined()
    expect(h.host.listenerCount('focus')).toBe(0)
    expect(h.host.listenerCount(RUN_DECIDED_EVENT)).toBe(0)
    expect(h.host.document.listenerCount('visibilitychange')).toBe(0)
    release?.()
    await flush()
    expect(h.delivered).toHaveLength(0)

    h.host.fire('focus')
    await poll.refresh(true)
    expect(h.delivered).toHaveLength(0)
    expect(h.rpc.count('run/list')).toBe(1)
  })

  it('list 或单个实例 load 失败时保留上次视图，下次仍能刷新', async () => {
    const h = harness()
    let failList = false
    let failA = false
    h.rpc.on('run/list', () => {
      if (failList) throw new Error('断开')
      return { instances: [summary('a', 'waiting'), summary('b', 'waiting')] }
    })
    h.rpc.on('run/load', (args) => {
      if (args.id === 'a' && failA) throw new Error('读失败')
      return view(String(args.id), args.id === 'a' ? 11 : 22)
    })
    const poll = setup(h)
    poll.start()
    await flush()
    expect(Object.keys(h.delivered[0] ?? {}).sort()).toEqual(['a', 'b'])

    failList = true
    await poll.refresh(true)
    expect(h.delivered).toHaveLength(1)

    failList = false
    failA = true
    await poll.refresh(true)
    const last = h.delivered.at(-1) ?? {}
    expect(last.a?.mtime).toBe(11)
    expect(last.b?.mtime).toBe(22)
    poll.stop()
  })

  it('没有页面环境时仍可手动 refresh', async () => {
    const h = harness()
    h.rpc.on('run/list', () => ({ instances: [summary('a', 'waiting')] }))
    h.rpc.on('run/load', () => view('a', 3))
    const poll = createGlobalPoll({
      rpc: h.rpc.asRpc(),
      onViews: (views) => h.delivered.push(views),
    })
    await poll.refresh(true)
    expect(h.delivered).toHaveLength(1)
    poll.stop()
    await poll.refresh(true)
    expect(h.rpc.count('run/list')).toBe(1)
  })
})

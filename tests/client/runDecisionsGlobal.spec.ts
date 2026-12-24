/**
 * `src/client/ui/run/globalCards.ts`：全局待决定提示的纯逻辑（候选状态、卡片推导、选项集合）。
 */

import { describe, expect, it } from 'vitest'
import {
  globalCardsOf,
  isDecisionCandidate,
  stepLabel,
} from '../../src/client/ui/run/globalCards.ts'
import { type InstanceView, initialRunState, type RunState } from '../../src/shared/runState.ts'
import { NODE_TYPE, type WorkflowDocument, type WorkflowEdge } from '../../src/shared/types.ts'

const NOW = '2026-10-02T14:30:00+08:00'

function edge(source: string, target: string): WorkflowEdge {
  return {
    id: `${source}->${target}`,
    source,
    target,
    sourceHandle: null,
    targetHandle: null,
  }
}

/** 有入口的图：scan → review → report，review 有无条件出边（可继续）。 */
const DOC_OPEN: WorkflowDocument = {
  nodes: [
    { id: 'scan', type: NODE_TYPE, position: { x: 0, y: 0 }, data: { prompt: 'a' } },
    {
      id: 'review',
      type: NODE_TYPE,
      position: { x: 0, y: 0 },
      data: { prompt: 'b', label: '审查' },
    },
    { id: 'report', type: NODE_TYPE, position: { x: 0, y: 0 }, data: { prompt: 'c' } },
  ],
  edges: [edge('scan', 'review'), edge('review', 'report')],
  viewport: { x: 0, y: 0, zoom: 1 },
}

/** review 是终点：没有出边，继续不可用。 */
const DOC_TERMINAL: WorkflowDocument = {
  nodes: [
    { id: 'scan', type: NODE_TYPE, position: { x: 0, y: 0 }, data: { prompt: 'a' } },
    { id: 'review', type: NODE_TYPE, position: { x: 0, y: 0 }, data: { prompt: 'b' } },
  ],
  edges: [edge('scan', 'review')],
  viewport: { x: 0, y: 0, zoom: 1 },
}

function state(over: Partial<RunState>, steps: string[]): RunState {
  return {
    ...initialRunState({
      instance: 'inst-1',
      workflow: 'wf',
      plan: 'plan-1',
      graph: '/data/graph.json',
      mode: 'subagent',
      now: NOW,
      steps,
    }),
    ...over,
  }
}

function view(id: string, document: WorkflowDocument, run: RunState): InstanceView {
  return {
    summary: {
      id,
      workflow: 'wf',
      planId: 'plan-1',
      mode: 'subagent',
      statePath: `/data/${id}/state.yaml`,
      createdAt: 0,
      current: false,
      status: run.status,
    },
    document,
    state: run,
    issues: [],
    mtime: 1,
    files: {},
    answers: {},
  }
}

describe('globalCardsOf / isDecisionCandidate', () => {
  it('waiting 且有失败的步骤：给出待决定项、标题、错误与三个选项', () => {
    const run = state(
      {
        status: 'waiting',
        nodes: {
          scan: { status: 'done' },
          review: { status: 'failed', round: 1, error: '审查失败：断言 1' },
          report: { status: 'pending' },
        },
      },
      ['scan', 'review', 'report'],
    )
    const cards = globalCardsOf({ a: view('a', DOC_OPEN, run) })
    expect(cards).toHaveLength(1)
    expect(cards[0]?.node).toBe('review')
    expect(cards[0]?.round).toBe(1)
    expect(cards[0]?.label).toBe('审查（review）')
    expect(cards[0]?.error).toBe('审查失败：断言 1')
    expect(cards[0]?.choices).toEqual(['continue', 'retry', 'stop'])
  })

  it('终点步骤没有无条件出边：不提供 continue，标题退回 id', () => {
    const run = state(
      {
        status: 'waiting',
        nodes: {
          scan: { status: 'done' },
          review: { status: 'failed', round: 2 },
        },
      },
      ['scan', 'review'],
    )
    const cards = globalCardsOf({ a: view('a', DOC_TERMINAL, run) })
    expect(cards).toHaveLength(1)
    expect(cards[0]?.choices).toEqual(['retry', 'stop'])
    expect(cards[0]?.label).toBe('review')
    expect(cards[0]?.round).toBe(2)
  })

  it('终态（cancelled / done）里遗留的失败不算待决定；旧版整体 failed 仍算', () => {
    const failed = { status: 'failed' as const, round: 1 }
    const cancelled = state(
      {
        status: 'cancelled',
        nodes: { scan: { status: 'done' }, review: failed, report: { status: 'pending' } },
      },
      ['scan', 'review', 'report'],
    )
    const done = state(
      {
        status: 'done',
        nodes: { scan: { status: 'done' }, review: failed, report: { status: 'done' } },
      },
      ['scan', 'review', 'report'],
    )
    const legacy = state(
      {
        status: 'failed',
        nodes: { scan: { status: 'done' }, review: failed, report: { status: 'pending' } },
      },
      ['scan', 'review', 'report'],
    )
    expect(globalCardsOf({ a: view('a', DOC_OPEN, cancelled) })).toHaveLength(0)
    expect(globalCardsOf({ a: view('a', DOC_OPEN, done) })).toHaveLength(0)
    expect(globalCardsOf({ a: view('a', DOC_OPEN, legacy) })).toHaveLength(1)
  })

  it('已经记过决定的失败不再列出；多失败/多实例逐项可达', () => {
    const run = state(
      {
        status: 'waiting',
        nodes: {
          scan: { status: 'done' },
          review: { status: 'failed', round: 1 },
          report: { status: 'failed', round: 1 },
        },
        log: [
          { at: NOW, node: 'review', event: 'decision', round: 1, choice: 'continue', by: 'user' },
        ],
      },
      ['scan', 'review', 'report'],
    )
    const other = state(
      {
        status: 'waiting',
        nodes: { scan: { status: 'done' }, review: { status: 'failed', round: 3 } },
      },
      ['scan', 'review', 'report'],
    )
    const cards = globalCardsOf({ a: view('a', DOC_OPEN, run), b: view('b', DOC_OPEN, other) })
    expect(cards.map((card) => `${card.view.summary.id}:${card.node}:${card.round}`)).toEqual([
      'a:report:1',
      'b:review:3',
    ])
  })

  it('状态为 null（文件校验失败）的实例不产生卡片', () => {
    const v = view('a', DOC_OPEN, state({ status: 'waiting' }, ['scan', 'review', 'report']))
    v.state = null
    expect(globalCardsOf({ a: v })).toHaveLength(0)
  })

  it('候选整体状态只认 waiting / failed（旧版兼容）', () => {
    expect(isDecisionCandidate('waiting')).toBe(true)
    expect(isDecisionCandidate('failed')).toBe(true)
    for (const status of ['pending', 'running', 'done', 'cancelled', undefined] as const) {
      expect(isDecisionCandidate(status)).toBe(false)
    }
  })

  it('stepLabel：名字加 id，没名字用 id，非步骤节点退回 id', () => {
    expect(stepLabel(DOC_OPEN, 'review')).toBe('审查（review）')
    expect(stepLabel(DOC_OPEN, 'scan')).toBe('scan')
    expect(stepLabel(DOC_OPEN, 'missing')).toBe('missing')
  })
})

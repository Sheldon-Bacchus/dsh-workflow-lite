/**
 * dsh-workflow-lite — 模型记进度：工具的 `state` 动作看或改实例的运行状态。
 *
 * @module @xiaoso/dsh-workflow-lite/host/runs/runProgress
 */

import { dirname } from 'node:path'
import { parseDocument } from 'yaml'
import { type CursorStep, type NextStep, runCursor } from '../../shared/runCursor.ts'
import {
  DECISION_LABELS,
  type DecisionChoice,
  type FailureDecision,
  graphFacts,
  initialRunState,
  isoNow,
  isPendingDecisionState,
  type LogEvent,
  NODE_STATUSES,
  type NodeRunState,
  type NodeStatus,
  openFailureDecisions,
  pendingFailureDecisions,
  progressOf,
  RUN_STATUSES,
  type RunGraphFacts,
  type RunLogEntry,
  type RunState,
  type RunStatus,
  statusFields,
  validateRunState,
} from '../../shared/runState.ts'
import { ensureDir, readFileText, writeFileAtomic } from '../store/atomic.ts'
import type { Outcome } from '../store/repoResult.ts'
import { fail, isRecordLike, type RunCore, type SessionRef, stateText } from './runCore.ts'
import { ensureWorkspaceIgnore, isInstanceId, snapshotFile, statePathFor } from './store.ts'

/** 模型经 `state` 动作对一个步骤的改动。 */
export interface NodePatch {
  status?: NodeStatus
  summary?: string
  outputs?: string[]
  verdict?: string
  error?: string
  by?: string
}

/** 用户对一次步骤失败的决定（`state` 动作的 `decision`）。 */
export interface DecisionPatch {
  node: string
  /** 缺省 = 步骤当前这一轮。 */
  round?: number
  choice: DecisionChoice
  /** 用户的说明或原话（进流水；可选）。 */
  note?: string
}

/** 模型经 `state` 动作的一次改动；什么都不给 = 只看。 */
export interface StatePatch {
  status?: RunStatus
  /** 空串 = 清掉。 */
  note?: string
  nodes?: Record<string, NodePatch>
  /** 追加一条说明（流水里记成 `note`）。 */
  log?: string
  /**
   * 用户对失败步骤的决定（继续 / 重试 / 停止）。只能单独提交：
   * 插件记一条 `decision` 流水、按选择改步骤与整体状态，再返回新的 `next`。
   */
  decision?: DecisionPatch
}

/** `state` 动作回给模型的东西：当前状态的要点。 */
export interface StateReport {
  instance: string
  workflow: string
  status: RunStatus
  note?: string
  updatedAt: string
  progress: {
    done: number
    total: number
    running?: string[]
    waiting?: string[]
    failed?: string[]
  }
  nodes: Record<string, NodeRunState>
  /** 最后执行的步骤（做完了、下游还没接上的；都接上了就是最近做完的那步）。 */
  last: CursorStep[]
  /** 接下来该做的步骤（按图、判定和流水推出来的）。 */
  next: NextStep[]
  /** 失败步骤等用户决定（没有就不回）；有它时 `next` 为空，先问用户。 */
  pendingDecisions?: FailureDecision[]
  /** 最近几条流水。 */
  recentLog: RunLogEntry[]
  /** 这次改了什么（只看时没有）。 */
  applied?: string[]
  /** 这次才开始记状态（实例原本不记）。 */
  created?: true
  /** 同一个决定重复提交：什么都没改。 */
  replayed?: true
}

type PatchResult =
  | { applied: string[]; replayed?: true }
  | { error: { code: 'invalid_args' | 'conflict'; message: string } }

export function failureNote(pending: readonly FailureDecision[]): string {
  return pending
    .map((item) => {
      const choices = item.choices.map((choice) => DECISION_LABELS[choice]).join(' / ')
      return `步骤 ${item.node}（第 ${item.round} 轮）失败，等用户决定：${choices}`
    })
    .join('；')
}

/** 整体状态改动记进流水的事件。 */
const RUN_EVENT: Record<RunStatus, LogEvent> = {
  pending: 'note',
  running: 'start',
  waiting: 'waiting',
  done: 'done',
  failed: 'failed',
  cancelled: 'note',
}

/** 步骤状态改动记进流水的事件。 */
const NODE_EVENT: Record<NodeStatus, LogEvent> = {
  pending: 'note',
  running: 'start',
  waiting: 'waiting',
  done: 'done',
  failed: 'failed',
  skipped: 'skipped',
}

type ProgressCore = Pick<
  RunCore,
  'store' | 'deps' | 'serial' | 'snapshot' | 'keepHistory' | 'joinFires'
>

/** 模型经 `state` 动作看或改一个实例的运行状态。 */
export class RunProgress {
  private readonly core: ProgressCore

  constructor(core: ProgressCore) {
    this.core = core
  }

  /**
   * 工具的 `state`：看或改一个实例的运行状态。
   *
   * - 不带改动 = 只看；
   * - 改步骤状态时插件补上轮次、开始 / 结束时间（{@link statusFields}），每处状态变化记一条流水，更新 `updatedAt`；
   * - 改完整份校验，不合法就整次拒绝、回问题清单（文件不动）；
   * - 实例原本不记状态（或状态文件不见了）时，按初始状态新建再改；
   * - 改了就是模型在这个实例里接着做：这期间发进会话的触发记到它上面（`joinFires`）。
   */
  async state(
    id: string | undefined,
    session: SessionRef,
    patch: StatePatch,
  ): Promise<Outcome<StateReport>> {
    const index = await this.core.store.read()
    const target = id ?? (session.id === undefined ? undefined : index.current[session.id])
    if (target === undefined) {
      return fail('not_found', '这个会话没有当前的工作流实例；给 instance，或先 compile / resume')
    }
    if (!isInstanceId(target)) return fail('invalid_args', `实例 id 不合法：${target}`)
    const found = index.instances.find((candidate) => candidate.id === target)
    if (found === undefined) return fail('not_found', `实例 ${target} 不存在`)
    const document = await this.core.snapshot(found)
    if (document === null) return fail('not_found', `实例 ${target} 的图快照不见了`)
    const facts = graphFacts(document)
    const changing =
      patch.status !== undefined ||
      patch.note !== undefined ||
      patch.log !== undefined ||
      patch.decision !== undefined ||
      Object.keys(patch.nodes ?? {}).length > 0

    // 步骤 id 先对一遍：大小写不对、写了文件节点都在这里说清楚。
    for (const key of Object.keys(patch.nodes ?? {})) {
      if (facts.steps.includes(key)) continue
      const near = facts.steps.find((step) => step.toLowerCase() === key.toLowerCase())
      return fail(
        'invalid_args',
        near === undefined
          ? `图里没有步骤 ${key}（文件节点不记状态）；步骤有：${facts.steps.join('、')}`
          : `图里没有步骤 ${key}，是不是 ${near}（大小写要一致）`,
      )
    }
    if (!changing && found.statePath === undefined) {
      return fail(
        'not_found',
        `实例 ${target} 不记运行状态；要开始记，带上改动调用 state（比如 status=running）`,
      )
    }

    return this.core.serial(target, async () => {
      // 排队期间索引可能变了（别的调用先建了状态），重新取一次。
      const record =
        (await this.core.store.read()).instances.find((candidate) => candidate.id === target) ??
        found
      const now = isoNow()
      let created = false
      let raw: unknown = null
      const statePath =
        record.statePath ?? statePathFor(this.core.deps.dataDir(), record.id, record.cwd)
      const text = record.statePath === undefined ? null : await readFileText(record.statePath)
      if (text !== null) {
        const doc = parseDocument(text)
        if (doc.errors.length === 0) raw = doc.toJS()
      }
      if (!isRecordLike(raw)) {
        if (!changing) {
          return fail<StateReport>('blocked', `实例 ${target} 的状态文件读不出来`, {
            statePath,
          })
        }
        // 新建（不记状态的实例开始记 / 文件不见了 / 写坏了）：从初始状态起步。
        created = true
        raw = initialRunState({
          instance: record.id,
          workflow: record.workflow,
          plan: record.planId,
          graph: snapshotFile(this.core.deps.dataDir(), record.id),
          mode: record.mode,
          ...(record.goal === undefined ? {} : { goal: record.goal }),
          now,
          steps: facts.steps,
        })
      }
      const draft = structuredClone(raw) as Record<string, unknown>
      const outcome: PatchResult = changing
        ? this.applyPatch(draft, patch, now, facts)
        : { applied: [] }
      if ('error' in outcome) return fail<StateReport>(outcome.error.code, outcome.error.message)
      const applied = outcome.applied
      const replayed = outcome.replayed === true
      const check = validateRunState(draft, facts, {
        instance: record.id,
        workflow: record.workflow,
        plan: record.planId,
      })
      if (check.state === null) {
        return fail<StateReport>(
          'invalid_args',
          changing ? '改完的状态不合法，没有保存' : '状态文件现在不合法',
          { issues: check.issues.map((issue) => `${issue.path}: ${issue.message}`) },
        )
      }
      if (changing && !replayed) {
        try {
          await ensureDir(dirname(statePath))
          if (record.cwd !== undefined) await ensureWorkspaceIgnore(record.cwd)
          await writeFileAtomic(statePath, stateText(check.state))
        } catch (error) {
          return fail<StateReport>(
            'io_error',
            `写状态失败：${error instanceof Error ? error.message : String(error)}`,
          )
        }
        if (record.statePath === undefined) {
          await this.core.store.update((current) => {
            const entry = current.instances.find((candidate) => candidate.id === record.id)
            if (entry !== undefined) entry.statePath = statePath
          })
        }
        await this.core.keepHistory(
          record,
          document,
          (raw as { nodes?: unknown }).nodes,
          check.state.nodes,
        )
        await this.core.joinFires(record, session.id ?? record.session)
      }
      const state = check.state
      const p = progressOf(state)
      const cursor = runCursor(document, state)
      return {
        ok: true as const,
        result: {
          instance: record.id,
          workflow: record.workflow,
          status: state.status,
          ...(state.note === undefined ? {} : { note: state.note }),
          updatedAt: state.updatedAt,
          progress: {
            done: p.done,
            total: p.total,
            ...(p.running.length > 0 ? { running: p.running } : {}),
            ...(p.waiting.length > 0 ? { waiting: p.waiting } : {}),
            ...(p.failed.length > 0 ? { failed: p.failed } : {}),
          },
          nodes: state.nodes,
          last: cursor.last,
          next: cursor.next,
          ...(cursor.pendingDecisions.length > 0
            ? { pendingDecisions: cursor.pendingDecisions }
            : {}),
          recentLog: state.log.slice(-5),
          ...(changing ? { applied } : {}),
          ...(created ? { created: true as const } : {}),
          ...(replayed ? { replayed: true as const } : {}),
        },
      }
    })
  }

  /** 把一次改动落到状态对象上（就地改），回给模型看的改动清单。 */
  private applyPatch(
    draft: Record<string, unknown>,
    patch: StatePatch,
    now: string,
    facts: Pick<RunGraphFacts, 'open'>,
  ): PatchResult {
    const applied: string[] = []
    const log: Record<string, unknown>[] = Array.isArray(draft.log)
      ? (draft.log as Record<string, unknown>[])
      : []
    draft.log = log
    const nodes: Record<string, Record<string, unknown>> = isRecordLike(draft.nodes)
      ? (draft.nodes as Record<string, Record<string, unknown>>)
      : {}
    draft.nodes = nodes

    if (
      patch.decision !== undefined &&
      (patch.status !== undefined ||
        patch.note !== undefined ||
        patch.log !== undefined ||
        Object.keys(patch.nodes ?? {}).length > 0)
    ) {
      return {
        error: {
          code: 'invalid_args',
          message:
            '提交 decision 时只带 decision（说明写在 decision.note）：先提交决策，插件会改整体状态，再照返回的 next 继续，不要在同一个调用里带 status / note / nodes / log',
        },
      }
    }

    const top = RUN_STATUSES.find((status) => status === draft.status)
    const topChange = patch.status !== undefined && patch.status !== top ? patch.status : undefined

    // 整体已经取消：只许真正在途（running / waiting）的步骤收尾（done / failed / skipped 或写进度），
    // 不许开始新步骤、不许把 canceled 后在途的步骤再拉回 running、不许复活终态步骤、不许改整体状态。
    if (patch.decision === undefined && top === 'cancelled') {
      if (patch.status !== undefined && patch.status !== 'cancelled') {
        return {
          error: {
            code: 'conflict',
            message: `整体已经 cancelled，不能再改成 ${patch.status}；用户选择停止后只等未完成的兄弟步骤收尾`,
          },
        }
      }
      for (const [id, change] of Object.entries(patch.nodes ?? {})) {
        const nodeNow = isRecordLike(nodes[id]) ? (nodes[id] as Record<string, unknown>) : {}
        const before = NODE_STATUSES.find((status) => status === nodeNow.status) ?? 'pending'
        const touches =
          change.status !== undefined ||
          change.summary !== undefined ||
          change.outputs !== undefined ||
          change.verdict !== undefined ||
          change.error !== undefined ||
          change.by !== undefined
        if (!touches) continue
        if (
          (before === 'running' || before === 'waiting') &&
          (change.status === undefined ||
            change.status === before ||
            change.status === 'done' ||
            change.status === 'failed' ||
            change.status === 'skipped')
        ) {
          continue
        }
        return {
          error: {
            code: 'conflict',
            message: `整体已经 cancelled，只允许在途（running / waiting）步骤收尾（done / failed / skipped）或写进度；不能改步骤 ${id}（当前 ${before}${change.status === undefined || change.status === before ? '' : ` → ${change.status}`}）`,
          },
        }
      }
    }

    // 已有失败步骤等用户决定时，先别开新步骤、别直接动那个失败的步骤（要动就走 decision）。
    // 同一批次里已经派出去的步骤照常收回：running / waiting 的收尾与失败可以照记。
    if (patch.decision === undefined) {
      const introducesFailure = Object.values(patch.nodes ?? {}).some(
        (change) => change.status === 'failed',
      )
      const pendingNow = openFailureDecisions(
        draft as unknown as Pick<RunState, 'nodes' | 'log'> & { status?: RunStatus },
        facts,
      )
      if (
        pendingNow.length > 0 &&
        top !== 'cancelled' &&
        (isPendingDecisionState({ status: top }) || introducesFailure)
      ) {
        const pendingIds = new Set(pendingNow.map((item) => item.node))
        if (
          patch.status !== undefined &&
          patch.status !== top &&
          (patch.status === 'pending' ||
            patch.status === 'running' ||
            patch.status === 'done' ||
            patch.status === 'failed')
        ) {
          return {
            error: {
              code: 'conflict',
              message:
                '有步骤失败还没等用户决定：先用 decision 提交 continue / retry / stop，别直接改整体状态',
            },
          }
        }
        for (const [id, change] of Object.entries(patch.nodes ?? {})) {
          if (change.status === undefined) continue
          const nodeNow = isRecordLike(nodes[id]) ? (nodes[id] as Record<string, unknown>) : {}
          const before = NODE_STATUSES.find((status) => status === nodeNow.status) ?? 'pending'
          if (change.status === before) continue
          if (pendingIds.has(id)) {
            return {
              error: {
                code: 'conflict',
                message: `步骤 ${id} 失败还没等用户决定：先用 decision 提交 continue / retry / stop，不要直接改它的状态`,
              },
            }
          }
          if (change.status === 'running' && (before === 'pending' || before === 'waiting')) {
            return {
              error: {
                code: 'conflict',
                message: `有步骤失败还没等用户决定：先不要开始 ${id}，等用户决定后照 next 继续`,
              },
            }
          }
          if (change.status === 'done' && before === 'pending') {
            return {
              error: {
                code: 'conflict',
                message: `有步骤失败还没等用户决定：先不要给还没开始的 ${id} 记 done`,
              },
            }
          }
        }
      }
    }

    // 整体开始记在步骤前面，整体收尾（done / failed …）记在步骤后面——流水按发生的顺序读。
    const recordTop = (status: RunStatus, detail?: string): void => {
      draft.status = status
      applied.push(`整体：${top ?? '（无）'} → ${status}`)
      const text =
        detail ??
        (status === 'cancelled' ? '整体取消' : status === 'pending' ? '整体改回待执行' : undefined)
      log.push({
        at: now,
        event: RUN_EVENT[status],
        ...(text === undefined ? {} : { detail: text }),
      })
    }
    if (topChange === 'running') recordTop(topChange)

    for (const [id, change] of Object.entries(patch.nodes ?? {})) {
      const node: Record<string, unknown> = isRecordLike(nodes[id]) ? nodes[id] : {}
      nodes[id] = node
      const before = NODE_STATUSES.find((status) => status === node.status) ?? 'pending'
      if (change.status !== undefined && change.status !== before) {
        const fields = statusFields(node as unknown as NodeRunState, change.status, now)
        for (const [key, value] of Object.entries(fields)) {
          if (value === null) delete node[key]
          else node[key] = value
        }
        applied.push(`步骤 ${id}：${before} → ${change.status}`)
        // 用户指定的下一步：开始做了（或跳过、改了状态）就划掉，划完删掉这个字段。
        if (change.status !== 'pending' && Array.isArray(draft.next) && draft.next.includes(id)) {
          const rest = (draft.next as unknown[]).filter((item) => item !== id)
          if (rest.length > 0) draft.next = rest
          else delete draft.next
          applied.push(`用户指定的下一步 ${id} 已接上，划掉`)
        }
      }
      for (const key of ['summary', 'verdict', 'error', 'by'] as const) {
        const value = change[key]
        if (value === undefined) continue
        if (value.trim() === '') delete node[key]
        else node[key] = value
        applied.push(`步骤 ${id}：写了 ${key}`)
      }
      if (change.outputs !== undefined) {
        if (change.outputs.length === 0) delete node.outputs
        else node.outputs = change.outputs
        applied.push(`步骤 ${id}：写了 outputs`)
      }
      if (change.status !== undefined && change.status !== before) {
        const status = change.status
        log.push({
          at: now,
          node: id,
          event: NODE_EVENT[status],
          ...(typeof node.round === 'number' ? { round: node.round } : {}),
          ...(status === 'done' && typeof node.verdict === 'string'
            ? { verdict: node.verdict }
            : {}),
          ...(status === 'failed' && typeof node.error === 'string' ? { detail: node.error } : {}),
          ...(status === 'pending' ? { detail: '改回待执行' } : {}),
        })
      }
    }

    if (topChange !== undefined && topChange !== 'running') recordTop(topChange)
    if (patch.note !== undefined) {
      if (patch.note.trim() === '') delete draft.note
      else draft.note = patch.note
      applied.push('写了 note')
    }
    if (patch.log !== undefined && patch.log.trim() !== '') {
      log.push({ at: now, event: 'note', detail: patch.log })
      applied.push('记了一条说明')
    }

    if (patch.decision !== undefined) {
      const outcome = this.decide(draft, nodes, log, patch.decision, now, applied, recordTop, facts)
      if (outcome !== null) return outcome
    }

    // 失败但用户还没决定的步骤：整体停在 waiting 问用户，别让执行接着往下走。
    const pending = openFailureDecisions(
      draft as unknown as Pick<RunState, 'nodes' | 'log'> & { status?: RunStatus },
      facts,
    )
    const introducesFailure = Object.values(patch.nodes ?? {}).some(
      (change) => change.status === 'failed',
    )
    // 历史终态（done / cancelled 等）里遗留的 failed 步骤不算待决定；只有明确又记了失败或本就在跑才停。
    if (
      draft.status !== 'cancelled' &&
      pending.length > 0 &&
      (draft.status === 'running' ||
        introducesFailure ||
        isPendingDecisionState({ status: draft.status as RunStatus | undefined }))
    ) {
      if (draft.status !== 'waiting') recordTop('waiting', '有步骤失败，等用户决定')
      if (typeof draft.note !== 'string' || draft.note.trim() === '') {
        draft.note = failureNote(pending)
        applied.push('写了 note（等用户决定失败怎么办）')
      }
    }
    draft.updatedAt = now
    return { applied }
  }

  /** 落地用户对一次失败的决定；幂等：同一个决定重复提交什么都没改。返回 null 表示成功。 */
  private decide(
    draft: Record<string, unknown>,
    nodes: Record<string, Record<string, unknown>>,
    log: Record<string, unknown>[],
    decision: DecisionPatch,
    now: string,
    applied: string[],
    recordTop: (status: RunStatus, detail?: string) => void,
    facts: Pick<RunGraphFacts, 'open'>,
  ): PatchResult | null {
    const id = decision.node
    const node = nodes[id]
    if (!isRecordLike(node)) {
      return { error: { code: 'invalid_args', message: `没有步骤 ${id} 的运行状态，不能提交决策` } }
    }
    const currentRound = typeof node.round === 'number' ? node.round : undefined
    const round = decision.round ?? currentRound
    if (round === undefined) {
      return { error: { code: 'conflict', message: `步骤 ${id} 还没有轮次，没有待决定的失败` } }
    }
    const previous = log.find(
      (entry) => entry.event === 'decision' && entry.node === id && entry.round === round,
    )
    if (previous !== undefined) {
      if (previous.choice === decision.choice) return { applied: [], replayed: true }
      return {
        error: {
          code: 'conflict',
          message: `步骤 ${id} 第 ${round} 轮的决策已经记成 ${String(previous.choice)}，不能改成 ${decision.choice}；用户改了主意，就按新的意思改步骤状态`,
        },
      }
    }
    if (draft.status !== 'waiting' && draft.status !== 'failed') {
      return {
        error: {
          code: 'conflict',
          message: `整体状态是 ${String(draft.status ?? '未知')}，没有待决定的失败`,
        },
      }
    }
    if (node.status !== 'failed' || currentRound !== round) {
      return {
        error: {
          code: 'conflict',
          message: `步骤 ${id} 第 ${round} 轮没有待决定的失败（当前 ${String(node.status ?? 'pending')}${currentRound === undefined ? '' : `，第 ${currentRound} 轮`}）`,
        },
      }
    }
    const beforePending = pendingFailureDecisions(
      draft as unknown as Pick<RunState, 'nodes' | 'log' | 'status'>,
      facts,
    )
    const target = beforePending.find((item) => item.node === id && item.round === round)
    if (target === undefined) {
      return {
        error: {
          code: 'conflict',
          message: `步骤 ${id} 第 ${round} 轮没有待决定的失败（可能已经决定过）`,
        },
      }
    }
    if (!target.choices.includes(decision.choice)) {
      const choices = target.choices.map((choice) => DECISION_LABELS[choice]).join(' / ')
      return {
        error: {
          code: 'conflict',
          message:
            decision.choice === 'continue' && !facts.open.includes(id)
              ? `步骤 ${id} 没有可走的无条件出边，「继续」不可用；只能选：${choices}`
              : `步骤 ${id} 第 ${round} 轮不能选 ${DECISION_LABELS[decision.choice]}；可选：${choices}`,
        },
      }
    }
    const detail = decision.note?.trim()
    log.push({
      at: now,
      node: id,
      event: 'decision',
      round,
      choice: decision.choice,
      ...(detail === undefined || detail === '' ? {} : { detail }),
    })
    applied.push(`决策：步骤 ${id} 第 ${round} 轮 → ${DECISION_LABELS[decision.choice]}`)
    if (decision.choice === 'retry') {
      // 不经过 statusFields：轮次留着（下一次 running 算新的一轮），清掉上一轮的失败痕迹。
      node.status = 'pending'
      for (const key of ['finishedAt', 'verdict', 'error', 'summary', 'outputs']) delete node[key]
      applied.push(`步骤 ${id}：failed → pending（等重试，下一轮是第 ${round + 1} 轮）`)
    }

    if (decision.choice === 'stop') {
      recordTop('cancelled', '整体取消（用户选择停止）')
      delete draft.note
      delete draft.next
      return null
    }
    const pending = pendingFailureDecisions(
      draft as unknown as Pick<RunState, 'nodes' | 'log' | 'status'>,
      facts,
    )
    if (pending.length > 0) {
      if (draft.status !== 'waiting') recordTop('waiting', '还有步骤失败，等用户决定')
      if (typeof draft.note !== 'string' || draft.note.trim() === '') {
        draft.note = failureNote(pending)
        applied.push('写了 note（还有失败等用户决定）')
      }
    } else {
      const waiting = Object.entries(nodes)
        .filter(([, item]) => isRecordLike(item) && item.status === 'waiting')
        .map(([id]) => id)
      if (waiting.length > 0) {
        if (draft.status !== 'waiting') recordTop('waiting', '还有步骤在等用户')
      } else if (draft.status === 'waiting' || draft.status === 'failed') {
        recordTop('running', '用户已决定，接着做')
      }
      if (waiting.length === 0 && draft.note !== undefined) {
        delete draft.note
        applied.push('清掉 note')
      }
    }
    return null
  }
}

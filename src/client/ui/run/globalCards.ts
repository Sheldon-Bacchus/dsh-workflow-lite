/**
 * dsh-workflow-lite — 全局待决定提示的纯逻辑：哪些实例值得读状态、怎么从实例视图算待决定卡片。
 * 与总览、游标共用 `pendingFailureDecisions`，不重复实现口径。
 *
 * @module @xiaoso/dsh-workflow-lite/client/ui/run/globalCards
 */

import { displayName, isStep } from '../../../shared/model.ts'
import {
  type DecisionChoice,
  graphFacts,
  type InstanceView,
  pendingFailureDecisions,
  type RunStatus,
} from '../../../shared/runState.ts'
import type { WorkflowDocument } from '../../../shared/types.ts'

/** 全局浮层里的一项待决定失败。 */
export interface GlobalDecisionCard {
  view: InstanceView
  node: string
  round: number
  choices: readonly DecisionChoice[]
  /** 步骤标题（有名字时“名字（id）”，否则 id）。 */
  label: string
  error?: string
}

/** 列出实例摘要时，哪些整体状态可能带着待决定失败（旧版整体 failed 也兼容）。 */
export function isDecisionCandidate(status: RunStatus | undefined): boolean {
  return status === 'waiting' || status === 'failed'
}

/** 步骤标题：有自定义名就“名字（id）”，没有就 id。 */
export function stepLabel(document: WorkflowDocument, id: string): string {
  const node = document.nodes.find((candidateNode) => candidateNode.id === id)
  if (node === undefined || !isStep(node)) return id
  const label = node.data.label
  return displayName(id, label === undefined || label === '' ? undefined : label)
}

/**
 * 从已读到的实例视图算待决定项：与总览、游标同一口径（整体须在待决定态）。
 * @param views - 实例 id → 读到的实例视图。
 * @returns 所有实例里待用户决定的失败项。
 */
export function globalCardsOf(views: Record<string, InstanceView>): GlobalDecisionCard[] {
  const cards: GlobalDecisionCard[] = []
  for (const view of Object.values(views)) {
    if (view.state === null) continue
    const pending = pendingFailureDecisions(view.state, graphFacts(view.document))
    for (const item of pending) {
      const node = view.state.nodes[item.node]
      cards.push({
        view,
        node: item.node,
        round: item.round,
        choices: item.choices,
        label: stepLabel(view.document, item.node),
        ...(node?.error === undefined ? {} : { error: node.error }),
      })
    }
  }
  return cards
}

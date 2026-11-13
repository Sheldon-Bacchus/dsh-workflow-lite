/**
 * dsh-workflow-lite — 节点状态机（SDD §15.3）与徽标元数据。
 *
 * 状态判定规则：
 * 1. 无 prompt → draft；
 * 2. 无 ports → untyped；
 * 3. runtime + entry 齐且无未满足 requirements → ready；
 * 4. 声明 runtime 但缺 entry 或 requirements → needs-install；
 * 5. 纯 prompt（未声明 runtime/entry/requirements）→ prompt-only。
 *
 * @module @xiaoso/dsh-workflow-lite/shared/nodeStates
 */

import type { NodeData, NodePorts } from './types.ts'

export type NodeState = 'draft' | 'untyped' | 'ready' | 'needs-install' | 'prompt-only'

/**
 * 判断节点数据是否声明了有效端口（输入或输出至少有一个）。
 */
export function hasNodePorts(ports?: NodePorts | null): boolean {
  if (!ports) return false
  const inputs = Array.isArray(ports.inputs) ? ports.inputs : []
  const outputs = Array.isArray(ports.outputs) ? ports.outputs : []
  return inputs.length > 0 || outputs.length > 0
}

/**
 * 根据节点数据推导节点状态（SDD §15.3）。纯函数，不改原对象。
 *
 * @param data 节点数据（支持 NodeData 及 Partial<NodeData>）
 * @returns NodeState ('draft' | 'untyped' | 'ready' | 'needs-install' | 'prompt-only')
 */
export function deriveNodeState(data?: Partial<NodeData> | null): NodeState {
  // 1) 无 prompt → draft
  const prompt = typeof data?.prompt === 'string' ? data.prompt.trim() : ''
  if (prompt.length === 0) {
    return 'draft'
  }

  // 2) 无 ports → untyped
  if (!hasNodePorts(data?.ports)) {
    return 'untyped'
  }

  const hasRuntime = typeof data?.runtime === 'string' && data.runtime.trim().length > 0
  const hasEntry = typeof data?.entry === 'string' && data.entry.trim().length > 0
  const hasRequirements = Array.isArray(data?.requirements) && data.requirements.length > 0

  // 3 & 4) 声明 runtime 相关判定
  if (hasRuntime) {
    // 声明 runtime 但缺 entry 或 requirements → needs-install
    if (!hasEntry || hasRequirements) {
      return 'needs-install'
    }
    // runtime + entry 齐备且无未满足 requirements → ready
    return 'ready'
  }

  // 未声明 runtime 但有 requirements 或 entry，归入待安装/配置
  if (hasRequirements || hasEntry) {
    return 'needs-install'
  }

  // 5) 纯 prompt → prompt-only
  return 'prompt-only'
}

export interface NodeStateMeta {
  state: NodeState
  label: string
  zh: string
  color: string
  backgroundColor: string
  borderColor: string
}

export const NODE_STATE_META: Record<NodeState, NodeStateMeta> = {
  draft: {
    state: 'draft',
    label: 'draft',
    zh: '草稿',
    color: 'var(--wl-slate, #94a3b8)',
    backgroundColor: 'rgba(148, 163, 184, 0.12)',
    borderColor: 'rgba(148, 163, 184, 0.28)',
  },
  untyped: {
    state: 'untyped',
    label: 'untyped',
    zh: '未类型化',
    color: 'var(--wl-warn, #f59e0b)',
    backgroundColor: 'rgba(245, 158, 11, 0.12)',
    borderColor: 'rgba(245, 158, 11, 0.28)',
  },
  ready: {
    state: 'ready',
    label: 'ready',
    zh: '就绪',
    color: 'var(--wl-ok, #10b981)',
    backgroundColor: 'rgba(16, 185, 129, 0.12)',
    borderColor: 'rgba(16, 185, 129, 0.28)',
  },
  'needs-install': {
    state: 'needs-install',
    label: 'needs-install',
    zh: '待安装',
    color: 'var(--wl-danger, #ef4444)',
    backgroundColor: 'rgba(239, 68, 68, 0.12)',
    borderColor: 'rgba(239, 68, 68, 0.28)',
  },
  'prompt-only': {
    state: 'prompt-only',
    label: 'prompt-only',
    zh: '纯提示词',
    color: 'var(--wl-primary, #6366f1)',
    backgroundColor: 'rgba(99, 102, 241, 0.12)',
    borderColor: 'rgba(99, 102, 241, 0.28)',
  },
}

export function getNodeStateMeta(state: NodeState): NodeStateMeta {
  return NODE_STATE_META[state] ?? NODE_STATE_META.draft
}

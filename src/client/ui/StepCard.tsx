/**
 * dsh-workflow-lite — 步骤卡片端口展示（画布与卡片共用）。
 *
 * 当步骤节点声明了 ports 时，紧凑展示其输入/输出端口（名称、类型、必填标记）；
 * 未声明 ports 的老节点不渲染端口区块。
 *
 * @module @xiaoso/dsh-workflow-lite/client/ui/StepCard
 */

import { Handle, Position } from '@xyflow/react'
import type React from 'react'
import { deriveNodeState, getNodeStateMeta, type NodeState } from '../../shared/nodeStates.ts'
import type { NodeData, NodePorts, NodeRuntime, PortBindings } from '../../shared/types.ts'
import css from './canvas.module.css'
import { cx } from './primitives.tsx'

export interface StepCardPortsProps {
  ports?: NodePorts
  bindings?: PortBindings
  withHandles?: boolean
}

/**
 * 步骤卡片上的端口区块（画布节点内紧凑展示）。
 * 保持紧凑布局与设计令牌，老节点无 ports 时返回 null。
 */
export function StepCardPorts({
  ports,
  bindings,
  withHandles,
}: StepCardPortsProps): React.JSX.Element | null {
  if (!ports) return null
  const inputs = ports.inputs ?? []
  const outputs = ports.outputs ?? []
  if (inputs.length === 0 && outputs.length === 0) return null

  return (
    <div
      data-testid="wl-step-card-ports"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 3,
        marginTop: 6,
        paddingTop: 6,
        borderTop: '1px solid var(--wl-line-soft, rgba(255, 255, 255, 0.08))',
        fontSize: 'var(--wl-fs-micro, 11px)',
        lineHeight: 1.3,
      }}
    >
      {inputs.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span
            style={{
              color: 'var(--wl-text-3)',
              fontSize: '10px',
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
            }}
          >
            输入
          </span>
          {inputs.map((port) => {
            const binding = bindings?.[port.name]
            return (
              <div
                key={`in-${port.name}`}
                data-testid="wl-card-port-in"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 4,
                  color: 'var(--wl-text-2)',
                  position: 'relative',
                  paddingLeft: withHandles ? 6 : 0,
                }}
                title={port.description}
              >
                {withHandles && (
                  <Handle
                    id={`in-port-${port.name}`}
                    type="target"
                    position={Position.Left}
                    className={cx(css.handle, css.handlePort, css.handlePortIn, css.hPortIn)}
                    data-port-name={port.name}
                    data-port-type={port.type}
                    data-tip={`输入端口: ${port.name} (${port.type})`}
                    title={`输入端口: ${port.name} (${port.type})`}
                  />
                )}
                <span
                  style={{
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 3,
                  }}
                >
                  <span>
                    {port.name}
                    {port.required && (
                      <span
                        data-testid="wl-port-req"
                        style={{
                          color: 'var(--wl-danger, #ef4444)',
                          marginLeft: 2,
                          fontWeight: 'bold',
                        }}
                        title="必填"
                      >
                        *
                      </span>
                    )}
                  </span>
                  {binding && (
                    <span
                      data-testid="wl-port-bound"
                      style={{
                        color: 'var(--wl-primary, #6366f1)',
                        fontSize: '9px',
                        fontFamily: 'var(--wl-mono, monospace)',
                        padding: '0 3px',
                        borderRadius: 2,
                        background: 'var(--wl-hover, rgba(255, 255, 255, 0.08))',
                      }}
                      title={`来自 ${binding.node}.${binding.port}`}
                    >
                      ← {binding.node}.{binding.port}
                    </span>
                  )}
                </span>
                <span
                  data-testid="wl-port-type"
                  style={{
                    flex: 'none',
                    color: 'var(--wl-text-3)',
                    fontFamily: 'var(--wl-mono, monospace)',
                    fontSize: '10px',
                    padding: '0 4px',
                    borderRadius: 3,
                    background: 'var(--wl-hover, rgba(255, 255, 255, 0.06))',
                  }}
                >
                  {port.type}
                </span>
              </div>
            )
          })}
        </div>
      )}

      {outputs.length > 0 && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
            marginTop: inputs.length > 0 ? 3 : 0,
          }}
        >
          <span
            style={{
              color: 'var(--wl-text-3)',
              fontSize: '10px',
              fontWeight: 600,
              textTransform: 'uppercase',
              letterSpacing: '0.04em',
            }}
          >
            输出
          </span>
          {outputs.map((port) => (
            <div
              key={`out-${port.name}`}
              data-testid="wl-card-port-out"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 4,
                color: 'var(--wl-text-2)',
                position: 'relative',
                paddingRight: withHandles ? 6 : 0,
              }}
              title={port.description}
            >
              <span
                style={{
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {port.name}
                {port.required && (
                  <span
                    data-testid="wl-port-req"
                    style={{
                      color: 'var(--wl-danger, #ef4444)',
                      marginLeft: 2,
                      fontWeight: 'bold',
                    }}
                    title="必填"
                  >
                    *
                  </span>
                )}
              </span>
              <span
                data-testid="wl-port-type"
                style={{
                  flex: 'none',
                  color: 'var(--wl-text-3)',
                  fontFamily: 'var(--wl-mono, monospace)',
                  fontSize: '10px',
                  padding: '0 4px',
                  borderRadius: 3,
                  background: 'var(--wl-hover, rgba(255, 255, 255, 0.06))',
                }}
              >
                {port.type}
              </span>
              {withHandles && (
                <Handle
                  id={`out-port-${port.name}`}
                  type="source"
                  position={Position.Right}
                  className={cx(css.handle, css.handlePort, css.handlePortOut, css.hPortOut)}
                  data-port-name={port.name}
                  data-port-type={port.type}
                  data-tip={`输出端口: ${port.name} (${port.type})`}
                  title={`输出端口: ${port.name} (${port.type})`}
                />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export interface StepCardProps {
  id: string
  title: string
  ports?: NodePorts
  bindings?: PortBindings
  excerpt?: string
  selected?: boolean
  /** 节点完整数据（提供时优先用于计算状态）。 */
  data?: NodeData
  /** 节点提示词正文（未传 data 时回落）。 */
  prompt?: string
  /** 执行运行环境。 */
  runtime?: NodeRuntime
  /** 执行入口脚本。 */
  entry?: string
  /** 依赖清单。 */
  requirements?: string[]
  /** 显式指定状态（覆盖自动派生）。 */
  state?: NodeState
}

/**
 * 独立的步骤卡片展示组件。
 */
export function StepCard(props: StepCardProps): React.JSX.Element {
  const nodeData: Partial<NodeData> = props.data ?? {
    prompt: props.prompt ?? props.excerpt,
    ports: props.ports,
    runtime: props.runtime,
    entry: props.entry,
    requirements: props.requirements,
  }
  const state = props.state ?? deriveNodeState(nodeData)
  const meta = getNodeStateMeta(state)

  return (
    <div
      data-testid="wl-step-standalone"
      style={{
        padding: '10px 12px',
        borderRadius: 8,
        border: '1px solid var(--wl-line, rgba(255, 255, 255, 0.12))',
        background: 'var(--wl-panel, #1e1e24)',
        color: 'var(--wl-text, #fff)',
        width: 200,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          marginBottom: 4,
        }}
      >
        <div
          style={{
            fontWeight: 600,
            fontSize: '13px',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {props.title || props.id}
        </div>
        <span
          data-testid="wl-node-state-badge"
          data-node-state={state}
          style={{
            fontSize: '12px',
            lineHeight: 1,
            padding: '2px 6px',
            borderRadius: 4,
            fontWeight: 500,
            color: meta.color,
            backgroundColor: meta.backgroundColor,
            border: `1px solid ${meta.borderColor}`,
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
          title={meta.zh}
        >
          {meta.label}
        </span>
      </div>
      {props.excerpt && (
        <div style={{ color: 'var(--wl-text-3)', fontSize: '11px', lineHeight: 1.4 }}>
          {props.excerpt}
        </div>
      )}
      <StepCardPorts ports={props.ports} bindings={props.bindings} />
    </div>
  )
}

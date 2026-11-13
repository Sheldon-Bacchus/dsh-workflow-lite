/**
 * dsh-workflow-lite — 属性面板（右侧，选中东西时才出现）。
 *
 * 选中步骤：名称、提示词、产出文件、连接，底部是复制 / 存为模板 / 删除。
 * 选中连线：两端、"什么时候走这条线"、删除。
 *
 * 文本框都是受控的：每敲一个字就改文档（合并成一条撤销步），失焦时封口。
 * 不合法的值（带竖线的名称、绝对路径的产出、带空格的判据）**不写进文档**，只在原地标红——
 * 文档里永远只有能保存的东西。
 *
 * @module @xiaoso/dsh-workflow-lite/client/ui/Inspector
 */

import { useEffect, useRef, useState } from 'react'
import type { GraphAnalysis } from '../../shared/graph.ts'
import { MAX_TEXT_CODEPOINTS } from '../../shared/limits.ts'
import { canonicalOutput, idKey, isInput, isResource, isStep } from '../../shared/model.ts'
import { portTypesCompatible } from '../../shared/linkRules.ts'
import { checkText, checkWhen, isVerdictWhen } from '../../shared/naming.ts'
import { edgeKind, flowEdges, nodeIndex, outputsOf } from '../../shared/resources.ts'
import type {
  NodeData,
  NodePorts,
  StepNode,
  WorkflowDocument,
  WorkflowEdge,
  WorkflowNode,
} from '../../shared/types.ts'
import type { HostAccess } from '../app/host.ts'
import type { T } from '../i18n.ts'
import { type Edit, findNode, type Selection, whenOf } from '../model/editor.ts'
import { type FocusFile, HandoffField } from './Handoff.tsx'
import hand from './handoff.module.css'
import { Icon } from './Icon.tsx'
import { InputPanel, StepInputsField } from './InputPanel.tsx'
import css from './inspector.module.css'
import { LinkRow } from './LinkRow.tsx'
import { WHEN_COLOR, type WhenKind, whenKind } from './lines.ts'
import { EDIT_VIEW, Presence, useResizeFlip, useSwap } from './motion.tsx'
import { EdgeHead, StepHead } from './NodeHeads.tsx'
import { PreviewCard } from './PreviewCard.tsx'
import { cx } from './primitives.tsx'
import { ResourcePanel } from './ResourcePanel.tsx'
import type { PickMemory } from './ResourcePresets.tsx'
import { ResourceEdgeBody, ResourceIcon, StepResourcesField } from './Resources.tsx'
import { stepName } from './resourceUi.ts'
import { Segmented } from './Segmented.tsx'
import { lookOf, StepMark } from './StepMark.tsx'
import ui from './ui.module.css'

export interface InspectorProps {
  t: T
  doc: WorkflowDocument
  analysis: GraphAnalysis
  selection: NonNullable<Selection>
  /** 刚加进来的空白步骤：面板一出来就把光标放进提示词。 */
  focusPrompt: boolean
  onEdit(edit: Edit): void
  onSelect(selection: Selection): void
  onSeal(): void
  onDuplicate(id: string): void
  onRemoveNode(id: string): void
  onSaveTemplate(name: string, data: NodeData): Promise<boolean>
  /** 悬停到一个资源：画布高亮用到它的步骤。 */
  onFocusFile: FocusFile
  /** 给资源选文件、文件夹、Skill 时看主机。 */
  host: HostAccess
  /** 标题栏里关闭按钮左边的切换（实例视图里「运行 / 编辑」）；模板编辑不给。 */
  tabs?: React.ReactNode
  /** 工作流名（换引用的记忆时用）；实例视图不给。 */
  workflow?: string | null
  /** 换一条记忆、把资源卡换成记忆：弹「选已有的 / 新建」。 */
  onPickMemory?: PickMemory
}

function titleOf(node: WorkflowNode | undefined, fallback: string): string {
  return stepName(node, fallback)
}

export function Inspector(props: InspectorProps): React.JSX.Element | null {
  const { doc, selection } = props
  if (selection.kind === 'node') {
    const node = findNode(doc, selection.id)
    if (node === undefined) return null
    // 换一个节点就换一个面板实例：草稿、"存为模板"表单这些局部状态不该串到别的节点上。
    if (isResource(node)) {
      return (
        <ResourcePanel
          key={idKey(node.id)}
          t={props.t}
          doc={doc}
          node={node}
          host={props.host}
          onEdit={props.onEdit}
          onSelect={props.onSelect}
          onSeal={props.onSeal}
          onFocusFile={props.onFocusFile}
          onRemove={props.onRemoveNode}
          tabs={props.tabs}
          workflow={props.workflow ?? null}
          {...(props.onPickMemory === undefined ? {} : { onPickMemory: props.onPickMemory })}
        />
      )
    }
    if (isInput(node)) {
      return (
        <InputPanel
          key={idKey(node.id)}
          t={props.t}
          doc={doc}
          node={node}
          onEdit={props.onEdit}
          onSelect={props.onSelect}
          onSeal={props.onSeal}
          onRemove={props.onRemoveNode}
          tabs={props.tabs}
        />
      )
    }
    return <NodePanel key={idKey(node.id)} {...props} node={node} />
  }
  const edge = doc.edges.find((candidate) => candidate.id === selection.id)
  // 连线按两端认实例而不按 id：改判据会换 id，按 id 认的话每敲一个字面板都会重建、丢焦点。
  return edge === undefined ? null : (
    <EdgePanel key={`${idKey(edge.source)}->${idKey(edge.target)}`} {...props} edge={edge} />
  )
}

// ─────────────────────────────────────────────────────────────
// 步骤
// ─────────────────────────────────────────────────────────────

/**
 * 匹配首行标引：[dsh-bio:node=<id>@<digest12>]
 * 将首行标引与正文拆分，使标引在编辑框中只读保护，防止误删或篡改。
 */
export function splitPromptMarker(rawPrompt: string): { marker?: string; body: string } {
  const firstNewline = rawPrompt.search(/\r?\n/)
  if (firstNewline === -1) {
    if (/^\[dsh-bio:node=[^@\]\r\n]+@[^\]\r\n]+\]$/.test(rawPrompt.trim())) {
      return { marker: rawPrompt.trim(), body: '' }
    }
    return { marker: undefined, body: rawPrompt }
  }

  const firstLine = rawPrompt.slice(0, firstNewline).trim()
  if (!/^\[dsh-bio:node=[^@\]\r\n]+@[^\]\r\n]+\]$/.test(firstLine)) {
    return { marker: undefined, body: rawPrompt }
  }

  let remainder = rawPrompt.slice(firstNewline)
  if (remainder.startsWith('\r\n\r\n')) {
    remainder = remainder.slice(4)
  } else if (remainder.startsWith('\n\n')) {
    remainder = remainder.slice(2)
  } else if (remainder.startsWith('\r\n')) {
    remainder = remainder.slice(2)
  } else if (remainder.startsWith('\n')) {
    remainder = remainder.slice(1)
  }

  return { marker: firstLine, body: remainder }
}

/**
 * 组合标引与正文；若包含标引则标引始终锁定在第一行。
 */
export function joinPromptMarker(marker: string | undefined, body: string): string {
  if (!marker) return body
  if (body === '') return marker
  return `${marker}\n\n${body}`
}

function NodePanel(props: InspectorProps & { node: StepNode }): React.JSX.Element {
  const { t, node, doc, analysis, onEdit, onSelect } = props
  const merge = (field: string): string => `${idKey(node.id)}:${field}`
  const [templating, setTemplating] = useState(false)
  const [templateName, setTemplateName] = useState(node.id)

  useEffect(() => {
    setTemplating(false)
    setTemplateName(node.id)
  }, [node.id])

  const prompt = node.data.prompt ?? ''
  const { marker: promptMarker, body: promptBody } = splitPromptMarker(prompt)
  const key = idKey(node.id)
  // 换选中的东西：旧内容滑出、新内容按画布上的左右滑进来（面板按选中项挂键，见 useSwap）。
  const swap = useSwap<HTMLElement>(key, node.position.x, EDIT_VIEW)
  // 画布上连了 / 断了一条线：清单里那一行浮出 / 淡出，其余的滑到新位置。
  const incomingRef = useResizeFlip({ exit: true, enter: true })
  const outgoingRef = useResizeFlip({ exit: true, enter: true })
  // 连接清单只列步骤之间的线；连着资源的线在上面的「资源」里。
  const flow = flowEdges(doc)
  const incoming = flow.filter((edge) => idKey(edge.target) === key)
  const outgoing = flow.filter((edge) => idKey(edge.source) === key)

  return (
    <aside
      ref={swap}
      className={cx(ui.panel, css.panel)}
      data-testid="wl-inspector"
      aria-label={t('ins.name')}
    >
      <StepHead
        t={t}
        node={node}
        onEdit={onEdit}
        onSeal={props.onSeal}
        extra={props.tabs}
        onClose={() => onSelect(null)}
      />

      <div className={cx(css.body, ui.scrollFade)}>
        <DescriptionField
          t={t}
          value={node.data.description ?? ''}
          onChange={(description) =>
            onEdit({
              type: 'patchNode',
              id: node.id,
              patch: { description: description === '' ? undefined : description },
              merge: merge('description'),
            })
          }
          onBlur={props.onSeal}
        />

        {promptMarker && (
          <div
            data-testid="wl-prompt-marker"
            style={{
              padding: '6px 8px',
              borderRadius: 'calc(6px * var(--wl-round, 1))',
              background: 'var(--wl-hover)',
              border: '1px solid var(--wl-line, rgba(255, 255, 255, 0.15))',
              fontSize: 'var(--wl-fs-micro, 11px)',
              lineHeight: 1.4,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 2,
              }}
            >
              <span style={{ color: 'var(--wl-text-3)' }}>首行标引（只读）</span>
              <span
                style={{
                  fontSize: '10px',
                  color: 'var(--wl-primary, #6366f1)',
                  fontFamily: 'var(--wl-mono)',
                }}
              >
                只读保护
              </span>
            </div>
            <code
              data-testid="wl-prompt-marker-code"
              style={{
                display: 'block',
                fontFamily: 'var(--wl-mono, monospace)',
                fontSize: '11px',
                color: 'var(--wl-text)',
                wordBreak: 'break-all',
                userSelect: 'all',
              }}
            >
              {promptMarker}
            </code>
          </div>
        )}

        <PreviewCard
          t={t}
          label={t('ins.prompt')}
          text={promptMarker ? promptBody : prompt}
          name={titleOf(node, node.id)}
          badge={<StepMark look={lookOf(node.id, node.data)} size={15} />}
          meta={`${t('ins.prompt')} · ${[...(promptMarker ? promptBody : prompt)].length} ${t('ins.chars')}`}
          copyLabel={t('run.copyPrompt')}
          desktop={undefined}
          testId="wl-ins-prompt-card"
          lines={6}
          help={
            promptMarker ? (
              <>
                {t('ins.promptHint')}
                <span
                  data-testid="wl-prompt-marker-hint"
                  style={{
                    display: 'block',
                    marginTop: 3,
                    color: 'var(--wl-text-3)',
                    fontSize: 'var(--wl-fs-micro, 11px)',
                  }}
                >
                  首行标引已锁定保护，编辑区仅修改正文。
                </span>
              </>
            ) : (
              t('ins.promptHint')
            )
          }
          autoEdit={props.focusPrompt}
          edit={{
            placeholder: t('ins.promptPlaceholder'),
            testId: 'wl-ins-prompt',
            onChange: (value) =>
              onEdit({
                type: 'patchNode',
                id: node.id,
                patch: { prompt: joinPromptMarker(promptMarker, value) },
                merge: merge('prompt'),
              }),
            onSeal: props.onSeal,
          }}
          note={promptMarker ? `首行标引：${promptMarker}` : undefined}
        />

        <StepPortsField
          ports={node.data.ports}
          node={node}
          doc={doc}
          onEdit={onEdit}
        />

        <StepResourcesField
          t={t}
          doc={doc}
          step={node}
          onEdit={onEdit}
          onSelect={onSelect}
          onFocusFile={props.onFocusFile}
        />

        <StepInputsField t={t} doc={doc} step={node} onSelect={onSelect} />

        <section className={css.field} data-testid="wl-links">
          <div className={css.label}>
            <span>{t('ins.links')}</span>
          </div>
          {incoming.length === 0 && outgoing.length === 0 ? (
            <p className={css.help}>{t('ins.noLinks')}</p>
          ) : (
            <>
              {incoming.length > 0 && (
                <div ref={incomingRef} className={css.links}>
                  <p className={css.linkGroup}>{t('ins.from')}</p>
                  {incoming.map((edge) => (
                    <LinkRow
                      key={edge.id}
                      t={t}
                      edge={edge}
                      direction="in"
                      other={findNode(doc, edge.source)}
                      otherId={edge.source}
                      back={analysis.backEdges.has(edge.id)}
                      testId="wl-link-row"
                      onPick={() => onSelect({ kind: 'edge', id: edge.id })}
                    />
                  ))}
                </div>
              )}
              {outgoing.length > 0 && (
                <div ref={outgoingRef} className={css.links}>
                  <p className={css.linkGroup}>{t('ins.to')}</p>
                  {outgoing.map((edge) => (
                    <LinkRow
                      key={edge.id}
                      t={t}
                      edge={edge}
                      direction="out"
                      other={findNode(doc, edge.target)}
                      otherId={edge.target}
                      back={analysis.backEdges.has(edge.id)}
                      testId="wl-link-row"
                      onPick={() => onSelect({ kind: 'edge', id: edge.id })}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      </div>

      <footer className={css.foot}>
        {templating ? (
          <form
            className={cx(css.templateForm, ui.rise)}
            onSubmit={(event) => {
              event.preventDefault()
              // 模板 = 步骤的 `data` + 它写的文件（作为产出清单，放回画布时再展开成资源卡）。
              const outputs = outputsOf(doc, node.id)
              const data =
                outputs.length === 0
                  ? node.data
                  : { ...node.data, output: canonicalOutput(outputs) }
              void props.onSaveTemplate(templateName, data).then((ok) => {
                if (ok) setTemplating(false)
              })
            }}
          >
            <input
              className={ui.input}
              value={templateName}
              placeholder={t('tpl.placeholder')}
              aria-label={t('tpl.name')}
              data-testid="wl-template-name"
              // biome-ignore lint/a11y/noAutofocus: 点了「存为模板」下一步就是起名
              autoFocus
              onChange={(event) => setTemplateName(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape') return
                event.stopPropagation()
                setTemplating(false)
              }}
            />
            <button type="submit" className={cx(ui.btn, ui.primary)}>
              {t('tpl.save')}
            </button>
            <button
              type="button"
              className={cx(ui.btn, ui.icon)}
              aria-label={t('common.cancel')}
              onClick={() => setTemplating(false)}
            >
              <Icon name="x" size={15} />
            </button>
          </form>
        ) : (
          <>
            <button
              type="button"
              className={cx(ui.btn, ui.soft, ui.small)}
              onClick={() => props.onDuplicate(node.id)}
            >
              <Icon name="copy" size={14} />
              {t('node.duplicate')}
            </button>
            <button
              type="button"
              className={cx(ui.btn, ui.soft, ui.small)}
              data-testid="wl-save-template"
              onClick={() => setTemplating(true)}
            >
              <Icon name="bookmark" size={14} />
              {t('node.saveTemplate')}
            </button>
            <span className={ui.grow} />
            <button
              type="button"
              className={cx(ui.btn, ui.icon, ui.small, ui.danger)}
              data-tip={t('node.delete')}
              aria-label={t('node.delete')}
              data-testid="wl-delete-node"
              onClick={() => props.onRemoveNode(node.id)}
            >
              <Icon name="trash" size={15} />
            </button>
          </>
        )}
      </footer>
    </aside>
  )
}

export interface StepPortsFieldProps {
  ports?: NodePorts
  node?: StepNode
  doc?: WorkflowDocument
  onEdit?(action: { type: 'patchNode'; id: string; patch: Partial<NodeData>; merge?: string }): void
  subtypes?: Record<string, string[]>
}

/** 步骤节点的端口声明（输入/输出端口契约与数据绑定），老节点无 ports 时不显示。 */
export function StepPortsField(props: StepPortsFieldProps): React.JSX.Element | null {
  const { ports, node, doc, onEdit, subtypes } = props
  if (!ports) return null
  const inputs = ports.inputs ?? []
  const outputs = ports.outputs ?? []
  if (inputs.length === 0 && outputs.length === 0) return null

  const otherStepNodes =
    doc && node
      ? doc.nodes.filter((n): n is StepNode => isStep(n) && idKey(n.id) !== idKey(node.id))
      : []

  return (
    <section className={css.field} data-testid="wl-step-ports">
      <div className={css.label}>
        <span>端口</span>
        <span className={css.count}>{inputs.length + outputs.length}</span>
      </div>
      <div className={css.links}>
        {inputs.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <p className={css.linkGroup}>输入</p>
            {inputs.map((port) => {
              const currentBinding = node?.data.bindings?.[port.name]
              const candidates: Array<{
                nodeId: string
                nodeLabel?: string
                portName: string
                type: string
              }> = []

              let disableReason = ''
              if (!doc || !node) {
                disableReason = '无上下文'
              } else if (otherStepNodes.length === 0) {
                disableReason = '无可用源节点'
              } else {
                for (const src of otherStepNodes) {
                  const srcOutputs = src.data.ports?.outputs ?? []
                  for (const outP of srcOutputs) {
                    if (portTypesCompatible(outP.type, port.type, subtypes)) {
                      candidates.push({
                        nodeId: src.id,
                        nodeLabel: src.data.label,
                        portName: outP.name,
                        type: outP.type,
                      })
                    }
                  }
                }
                if (candidates.length === 0) {
                  disableReason = '无类型兼容的输出端口'
                }
              }

              return (
                <div
                  key={`in-${port.name}`}
                  data-testid="wl-port-row-in"
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 4,
                    padding: '4px 8px',
                    borderRadius: 'calc(6px * var(--wl-round, 1))',
                    background: 'var(--wl-hover)',
                    fontSize: 'var(--wl-fs-meta)',
                  }}
                  title={port.description}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                    }}
                  >
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        color: 'var(--wl-text)',
                      }}
                    >
                      {port.name}
                      {port.required && (
                        <span
                          data-testid="wl-port-req"
                          style={{
                            color: 'var(--wl-danger, #ef4444)',
                            marginLeft: 3,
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
                        fontFamily: 'var(--wl-mono)',
                        fontSize: 'var(--wl-fs-micro)',
                        padding: '1px 6px',
                        borderRadius: 'calc(4px * var(--wl-round, 1))',
                        background: 'var(--wl-panel)',
                      }}
                    >
                      {port.type}
                    </span>
                  </div>

                  {/* 具名绑定下拉选择与已绑定展示 */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      marginTop: 2,
                    }}
                  >
                    {currentBinding ? (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 6,
                          width: '100%',
                        }}
                      >
                        <span
                          data-testid="wl-port-bound-source"
                          style={{
                            color: 'var(--wl-primary, #6366f1)',
                            fontFamily: 'var(--wl-mono)',
                            fontSize: '11px',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={`来自节点 ${currentBinding.node} 的端口 ${currentBinding.port}`}
                        >
                          ← {currentBinding.node}/{currentBinding.port}
                        </span>
                        {onEdit && node && (
                          <button
                            type="button"
                            data-testid="wl-clear-binding"
                            style={{
                              flex: 'none',
                              fontSize: '10px',
                              padding: '1px 5px',
                              borderRadius: 3,
                              background: 'transparent',
                              border: '1px solid var(--wl-line, rgba(255, 255, 255, 0.2))',
                              color: 'var(--wl-text-2)',
                              cursor: 'pointer',
                            }}
                            onClick={() => {
                              const next = { ...(node.data.bindings ?? {}) }
                              delete next[port.name]
                              onEdit({
                                type: 'patchNode',
                                id: node.id,
                                patch: { bindings: next },
                              })
                            }}
                          >
                            清除
                          </button>
                        )}
                      </div>
                    ) : (
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          width: '100%',
                        }}
                      >
                        <select
                          data-testid={`wl-bind-select-${port.name}`}
                          disabled={candidates.length === 0 || !onEdit || !node}
                          value=""
                          title={candidates.length === 0 ? disableReason : '选择源端口'}
                          style={{
                            width: '100%',
                            fontSize: '11px',
                            padding: '2px 4px',
                            borderRadius: 'calc(4px * var(--wl-round, 1))',
                            background: 'var(--wl-panel)',
                            color: candidates.length === 0 ? 'var(--wl-text-3)' : 'var(--wl-text)',
                            border: '1px solid var(--wl-line, rgba(255, 255, 255, 0.15))',
                          }}
                          onChange={(e) => {
                            const val = e.currentTarget.value
                            if (!val || !onEdit || !node) return
                            const [sNode, sPort] = val.split('::')
                            const next = { ...(node.data.bindings ?? {}) }
                            next[port.name] = { node: sNode, port: sPort }
                            onEdit({
                              type: 'patchNode',
                              id: node.id,
                              patch: { bindings: next },
                            })
                          }}
                        >
                          <option value="" disabled>
                            {candidates.length === 0 ? disableReason : '-- 选择源端口 --'}
                          </option>
                          {candidates.map((c) => (
                            <option
                              key={`${c.nodeId}::${c.portName}`}
                              value={`${c.nodeId}::${c.portName}`}
                            >
                              {c.nodeLabel ? `${c.nodeLabel} (${c.nodeId})` : c.nodeId} / {c.portName} ({c.type})
                            </option>
                          ))}
                        </select>
                        {candidates.length === 0 && disableReason && (
                          <span
                            data-testid="wl-bind-disabled-reason"
                            style={{
                              flex: 'none',
                              fontSize: '10px',
                              color: 'var(--wl-text-3)',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {disableReason}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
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
              gap: 4,
              marginTop: inputs.length > 0 ? 6 : 0,
            }}
          >
            <p className={css.linkGroup}>输出</p>
            {outputs.map((port) => (
              <div
                key={`out-${port.name}`}
                data-testid="wl-port-row-out"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  padding: '4px 8px',
                  borderRadius: 'calc(6px * var(--wl-round, 1))',
                  background: 'var(--wl-hover)',
                  fontSize: 'var(--wl-fs-meta)',
                }}
                title={port.description}
              >
                <span
                  style={{
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    color: 'var(--wl-text)',
                  }}
                >
                  {port.name}
                  {port.required && (
                    <span
                      data-testid="wl-port-req"
                      style={{
                        color: 'var(--wl-danger, #ef4444)',
                        marginLeft: 3,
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
                    fontFamily: 'var(--wl-mono)',
                    fontSize: 'var(--wl-fs-micro)',
                    padding: '1px 6px',
                    borderRadius: 'calc(4px * var(--wl-round, 1))',
                    background: 'var(--wl-panel)',
                  }}
                >
                  {port.type}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}

/** 一句话描述（给人看：步骤库条目、画布卡片），不进计划。 */
export function DescriptionField(props: {
  t: T
  value: string
  /** 缺省是步骤、资源卡那句占位。 */
  placeholder?: string
  onChange(value: string): void
  onBlur?: () => void
}): React.JSX.Element {
  const { t } = props
  const problem = checkText(props.value, t('ins.description'))
  return (
    <section className={css.field}>
      <div className={css.label}>
        <span>{t('ins.description')}</span>
      </div>
      <input
        className={ui.input}
        value={props.value}
        placeholder={props.placeholder ?? t('ins.descriptionPlaceholder')}
        aria-label={t('ins.description')}
        aria-invalid={problem !== null}
        maxLength={MAX_TEXT_CODEPOINTS}
        data-testid="wl-description"
        // 描述是一行字：换行直接不让打进来。
        onChange={(event) => props.onChange(event.currentTarget.value.replace(/[\r\n]+/gu, ' '))}
        onBlur={props.onBlur}
      />
      <Presence show={problem !== null}>
        {problem !== null && <p className={css.error}>{problem.message}</p>}
      </Presence>
    </section>
  )
}

/** 连线两端的小图标：步骤用它的图标，资源用资源图标。 */
export function EndIcon(props: { node: WorkflowNode | undefined; id: string }): React.JSX.Element {
  if (props.node !== undefined && isInput(props.node)) {
    return (
      <span className={hand.askIcon}>
        <Icon name="ask" size={13} />
      </span>
    )
  }
  if (props.node !== undefined && isResource(props.node)) {
    return <ResourceIcon resource={props.node} />
  }
  const step = props.node !== undefined && !isResource(props.node) ? props.node : undefined
  return <StepMark look={lookOf(props.id, step?.data)} size={14} />
}

// ─────────────────────────────────────────────────────────────
// 连线
// ─────────────────────────────────────────────────────────────

/**
 * 右栏换到一条连线时的 {@link useSwap} 参数：按两端认（和面板的键一样，改判据不算换了一条），
 * 横坐标取两端中点。实例视图的右栏也用它，两边写法一致，「运行 / 编辑」来回切时不滑。
 */
export function edgeSwap(
  doc: InspectorProps['doc'],
  edge: WorkflowEdge,
): { key: string; at: number } {
  const ends = [findNode(doc, edge.source), findNode(doc, edge.target)].filter(
    (node) => node !== undefined,
  )
  const at =
    ends.length === 0 ? 0 : ends.reduce((sum, node) => sum + node.position.x, 0) / ends.length
  return { key: `${idKey(edge.source)}->${idKey(edge.target)}`, at }
}

export interface EdgePortsFieldProps {
  edge: WorkflowEdge
  source?: WorkflowNode
  target?: WorkflowNode
  subtypes?: Record<string, string[]>
  onEdit(action: Edit): void
}

/**
 * 连线端口选择器（端口级连线 B 方案）：
 * 选中步骤间连线时，可选择源输出端口与目标输入端口。
 * 未声明端口或未选时回落节点级。
 */
export function EdgePortsField(props: EdgePortsFieldProps): React.JSX.Element | null {
  const { edge, source, target, onEdit, subtypes } = props
  const currentSourcePort = edge.data?.sourcePort ?? ''
  const currentTargetPort = edge.data?.targetPort ?? ''

  const [draftSource, setDraftSource] = useState(currentSourcePort)
  const [draftTarget, setDraftTarget] = useState(currentTargetPort)

  // 外部状态变化（如撤销/重做、切换连线）时同步草稿；hooks 必须在任何提前返回之前
  useEffect(() => {
    setDraftSource(currentSourcePort)
    setDraftTarget(currentTargetPort)
  }, [edge.id, currentSourcePort, currentTargetPort])

  if (!source || !target || !isStep(source) || !isStep(target)) return null
  const sourceOutputs = source.data.ports?.outputs ?? []
  const targetInputs = target.data.ports?.inputs ?? []
  if (sourceOutputs.length === 0 && targetInputs.length === 0) return null

  const handleSourceChange = (val: string) => {
    if (!val) {
      // 联动清空：两边都空，提交落盘清空
      setDraftSource('')
      setDraftTarget('')
      onEdit({
        type: 'setEdgePorts',
        id: edge.id,
        sourcePort: undefined,
        targetPort: undefined,
      })
      return
    }

    setDraftSource(val)
    if (draftTarget && targetInputs.some((p) => p.name === draftTarget)) {
      // 两端均已合法选定，成对提交落盘
      onEdit({
        type: 'setEdgePorts',
        id: edge.id,
        sourcePort: val,
        targetPort: draftTarget,
      })
    }
    // 若目标端口未选定，不得落盘半指定边，仅更新本地草稿并联动提示
  }

  const handleTargetChange = (val: string) => {
    if (!val) {
      // 联动清空：两边都空，提交落盘清空
      setDraftSource('')
      setDraftTarget('')
      onEdit({
        type: 'setEdgePorts',
        id: edge.id,
        sourcePort: undefined,
        targetPort: undefined,
      })
      return
    }

    setDraftTarget(val)
    if (draftSource && sourceOutputs.some((p) => p.name === draftSource)) {
      // 两端均已合法选定，成对提交落盘
      onEdit({
        type: 'setEdgePorts',
        id: edge.id,
        sourcePort: draftSource,
        targetPort: val,
      })
    }
    // 若源端口未选定，不得落盘半指定边，仅更新本地草稿并联动提示
  }

  const isHalfSpecified = Boolean(draftSource) !== Boolean(draftTarget)
  const isFullyBound = Boolean(draftSource) && Boolean(draftTarget)

  const selectedSourcePortObj = sourceOutputs.find((p) => p.name === draftSource)
  const selectedTargetPortObj = targetInputs.find((p) => p.name === draftTarget)
  const isTypeCompatible =
    selectedSourcePortObj &&
    selectedTargetPortObj &&
    portTypesCompatible(selectedSourcePortObj.type, selectedTargetPortObj.type, subtypes)

  return (
    <section className={css.field} data-testid="wl-edge-ports">
      <div className={css.label}>
        <span>端口绑定</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={{ fontSize: 'var(--wl-fs-micro, 11px)', color: 'var(--wl-text-3)' }}>
            源端口（{titleOf(source, edge.source)} 输出）
          </span>
          <select
            aria-label="源端口"
            data-testid="wl-edge-source-port-select"
            className={ui.input}
            value={draftSource}
            style={{
              fontSize: 'var(--wl-fs-meta, 12px)',
              padding: '4px 8px',
              borderRadius: 'calc(4px * var(--wl-round, 1))',
              background: 'var(--wl-panel)',
              color: 'var(--wl-text)',
              border: '1px solid var(--wl-line, rgba(255, 255, 255, 0.15))',
            }}
            onChange={(e) => handleSourceChange(e.currentTarget.value)}
          >
            <option value="">-- 未指定（回落节点级）--</option>
            {sourceOutputs.map((p) => (
              <option key={`src-${p.name}`} value={p.name}>
                {p.name} ({p.type})
              </option>
            ))}
          </select>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={{ fontSize: 'var(--wl-fs-micro, 11px)', color: 'var(--wl-text-3)' }}>
            目标端口（{titleOf(target, edge.target)} 输入）
          </span>
          <select
            aria-label="目标端口"
            data-testid="wl-edge-target-port-select"
            className={ui.input}
            value={draftTarget}
            style={{
              fontSize: 'var(--wl-fs-meta, 12px)',
              padding: '4px 8px',
              borderRadius: 'calc(4px * var(--wl-round, 1))',
              background: 'var(--wl-panel)',
              color: 'var(--wl-text)',
              border: '1px solid var(--wl-line, rgba(255, 255, 255, 0.15))',
            }}
            onChange={(e) => handleTargetChange(e.currentTarget.value)}
          >
            <option value="">-- 未指定（回落节点级）--</option>
            {targetInputs.map((p) => (
              <option key={`tgt-${p.name}`} value={p.name}>
                {p.name} ({p.type})
              </option>
            ))}
          </select>
        </div>

        {isHalfSpecified && (
          <div
            data-testid="wl-edge-ports-hint"
            style={{
              fontSize: 'var(--wl-fs-micro, 11px)',
              color: 'var(--wl-warning, #f59e0b)',
              marginTop: 2,
              lineHeight: 1.4,
            }}
          >
            {draftSource
              ? `需成对指定：已选源端口「${draftSource}」，请同时选择目标端口以完成绑定（未成对前不落盘）。`
              : `需成对指定：已选目标端口「${draftTarget}」，请同时选择源端口以完成绑定（未成对前不落盘）。`}
          </div>
        )}

        {isFullyBound && !isTypeCompatible && (
          <div
            data-testid="wl-edge-ports-incompatible"
            style={{
              fontSize: 'var(--wl-fs-micro, 11px)',
              color: 'var(--wl-warning, #f59e0b)',
              marginTop: 2,
            }}
          >
            类型提示：<code>{selectedSourcePortObj?.type}</code> 与{' '}
            <code>{selectedTargetPortObj?.type}</code> 可能不兼容
          </div>
        )}

        {isFullyBound && (
          <div
            data-testid="wl-edge-ports-status"
            style={{
              fontSize: 'var(--wl-fs-micro, 11px)',
              color: 'var(--wl-text-2)',
              marginTop: 2,
            }}
          >
            已绑定：<code>{draftSource}</code> → <code>{draftTarget}</code>
          </div>
        )}

        {(isFullyBound || isHalfSpecified) && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 2 }}>
            <button
              type="button"
              data-testid="wl-edge-ports-clear-btn"
              style={{
                fontSize: '11px',
                padding: '2px 8px',
                borderRadius: 'calc(4px * var(--wl-round, 1))',
                background: 'transparent',
                border: '1px solid var(--wl-line, rgba(255, 255, 255, 0.2))',
                color: 'var(--wl-text-2)',
                cursor: 'pointer',
              }}
              onClick={() => {
                setDraftSource('')
                setDraftTarget('')
                onEdit({
                  type: 'setEdgePorts',
                  id: edge.id,
                  sourcePort: undefined,
                  targetPort: undefined,
                })
              }}
            >
              清空端口绑定（回落节点级）
            </button>
          </div>
        )}
      </div>
    </section>
  )
}

function EdgePanel(props: InspectorProps & { edge: WorkflowEdge }): React.JSX.Element {
  const { t, edge, doc, analysis, onEdit, onSelect } = props
  const spot = edgeSwap(doc, edge)
  const swapEdge = useSwap<HTMLElement>(spot.key, spot.at, EDIT_VIEW)
  const when = whenOf(edge)
  const [mode, setMode] = useState<WhenKind>(whenKind(when))
  const [draft, setDraft] = useState(mode === 'custom' ? (when ?? '') : '')
  const source = findNode(doc, edge.source)
  const target = findNode(doc, edge.target)
  const back = analysis.backEdges.has(edge.id)
  const kind = edgeKind(nodeIndex(doc), edge)
  /** 最近一次自己交出去的条件：外面的值等于它就不回灌（回灌会吃掉正在打的尾部空格）。 */
  const emitted = useRef(when)
  const merge = `${idKey(edge.source)}->${idKey(edge.target)}:when`

  // 撤销、或在画布上换了一条线：从文档重新取模式与草稿。
  useEffect(() => {
    if (when === emitted.current) return
    emitted.current = when
    const next = whenKind(when)
    setMode((current) => (current === 'custom' && next === 'always' ? current : next))
    if (next === 'custom') setDraft(when ?? '')
  }, [when])

  const setWhen = (value: string | undefined, typing = false): void => {
    emitted.current = value
    onEdit({ type: 'setWhen', id: edge.id, when: value, ...(typing ? { merge } : {}) })
  }

  const condition = draft.trim()
  const customError = mode === 'custom' && condition !== '' ? checkWhen(condition) : null

  const choose = (next: WhenKind): void => {
    setMode(next)
    if (next === 'always') setWhen(undefined)
    if (next === 'pass' || next === 'fail') setWhen(next)
    if (next === 'custom' && condition !== '' && checkWhen(condition) === null) setWhen(condition)
  }

  const verdict = mode === 'custom' ? condition : mode
  return (
    <aside
      ref={swapEdge}
      className={cx(ui.panel, css.panel)}
      data-testid="wl-inspector"
      aria-label={t('edge.title')}
    >
      <EdgeHead
        t={t}
        doc={doc}
        analysis={analysis}
        edge={edge}
        extra={props.tabs}
        onClose={() => onSelect(null)}
      />
      <div className={cx(css.body, ui.scrollFade)}>
        <div className={css.ends}>
          <button
            type="button"
            className={css.end}
            onClick={() => onSelect({ kind: 'node', id: edge.source })}
          >
            <EndIcon node={source} id={edge.source} />
            <span className={css.endName}>{titleOf(source, edge.source)}</span>
          </button>
          <span className={css.endArrow}>
            <Icon name="arrowRight" size={14} />
          </span>
          <button
            type="button"
            className={css.end}
            onClick={() => onSelect({ kind: 'node', id: edge.target })}
          >
            <EndIcon node={target} id={edge.target} />
            <span className={css.endName}>{titleOf(target, edge.target)}</span>
          </button>
        </div>

        {kind === 'ask' ? (
          <p className={css.help} data-testid="wl-edge-ask">
            {t('edge.askHint')}
          </p>
        ) : kind === 'write' || kind === 'read' ? (
          <ResourceEdgeBody t={t} edge={edge} kind={kind} onEdit={onEdit} />
        ) : (
          <>
            <EdgePortsField edge={edge} source={source} target={target} onEdit={onEdit} />

            <section className={css.field}>
              <div className={css.label}>
                <span>{t('edge.when')}</span>
              </div>
              <Segmented<WhenKind>
                label={t('edge.when')}
                value={mode}
                onChange={choose}
                options={[
                  { value: 'always', label: t('edge.always'), color: WHEN_COLOR.always },
                  { value: 'pass', label: t('edge.pass'), color: WHEN_COLOR.pass },
                  { value: 'fail', label: t('edge.fail'), color: WHEN_COLOR.fail },
                  { value: 'custom', label: t('edge.custom'), color: WHEN_COLOR.custom },
                ]}
              />
              {mode === 'custom' && (
                <>
                  <textarea
                    className={cx(ui.textarea, css.condition, ui.rise)}
                    value={draft}
                    rows={3}
                    placeholder={t('edge.customPlaceholder')}
                    aria-label={t('edge.custom')}
                    aria-invalid={customError !== null}
                    data-testid="wl-edge-custom"
                    onChange={(event) => {
                      // 条件要能写进计划里的一句话：换行就地换成空格。
                      const value = event.currentTarget.value.replace(/[\r\n]+/gu, ' ')
                      setDraft(value)
                      const trimmed = value.trim()
                      if (trimmed !== '' && checkWhen(trimmed) === null) setWhen(trimmed, true)
                    }}
                    onBlur={props.onSeal}
                  />
                  <Presence show={customError !== null}>
                    {customError !== null && <p className={css.error}>{customError.message}</p>}
                  </Presence>
                </>
              )}
              {mode === 'always' ? (
                <p className={css.help}>{t('edge.hintAlways')}</p>
              ) : verdict === '' ? null : isVerdictWhen(verdict) ? (
                <div className={css.verdict}>
                  <p className={css.help}>{t('edge.hintVerdict')}</p>
                  <code className={css.verdictCode}>VERDICT: {verdict}</code>
                </div>
              ) : (
                <p className={css.help}>{t('edge.hintJudge')}</p>
              )}
              {back && (
                <p className={css.note}>
                  <Icon name="loop" size={13} />
                  {t('edge.loop')}
                </p>
              )}
            </section>

            <HandoffField
              t={t}
              edge={edge}
              source={titleOf(source, edge.source)}
              onEdit={onEdit}
              onSeal={props.onSeal}
            />
          </>
        )}
      </div>

      <footer className={css.foot}>
        <span className={ui.grow} />
        <button
          type="button"
          className={cx(ui.btn, ui.small, ui.danger)}
          data-testid="wl-delete-edge"
          onClick={() => onEdit({ type: 'removeEdge', id: edge.id })}
        >
          <Icon name="trash" size={14} />
          {t('edge.remove')}
        </button>
      </footer>
    </aside>
  )
}

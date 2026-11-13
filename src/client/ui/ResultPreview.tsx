/**
 * dsh-workflow-lite — 产物结果查看器（面板内预览）。
 *
 * 产物点击后在面板内直接预览：
 * - 文本类：截取前 200 行，等宽字体渲染，带行数说明；
 * - 图片：直接内嵌显示；
 * - CSV / TSV：通过 DataTable 渲染前 50 行表格；
 * - JSON：自动格式化缩进，截取前 200 行；
 * - 二进制 / 大文件：提供下载与桌面打开操作。
 *
 * @module @xiaoso/dsh-workflow-lite/client/ui/ResultPreview
 */

import { useContext, useMemo } from 'react'
import type { Desktop } from '../app/desktop.ts'
import { type FileTarget, useRunFile, useRunImage } from '../app/useRunFile.ts'
import type { T } from '../i18n.ts'
import { extensionOf, fileBaseName, fileKindOf, formatBytes } from '../model/fileKind.ts'
import { tableFormat } from '../model/textShape.ts'
import type { WorkflowLiteRpc } from '../rpc.ts'
import { DataTable } from './DataTable.tsx'
import { FileTag } from './FileTag.tsx'
import { Icon } from './Icon.tsx'
import { OpenWith } from './OpenWith.tsx'
import { cx } from './primitives.tsx'
import { DisplayContext } from './ResourceDisplay.tsx'
import ui from './ui.module.css'

const BINARY_EXTS = new Set([
  'bam',
  'sam',
  'bai',
  'cram',
  'bcf',
  'gz',
  'tar',
  'zip',
  '7z',
  'bz2',
  'xz',
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'h5',
  'h5ad',
  'rds',
  'rdata',
  'feather',
  'parquet',
  'arrow',
  'exe',
  'dll',
  'so',
  'dylib',
  'bin',
  'iso',
  'mp3',
  'wav',
  'flac',
  'mp4',
  'mkv',
  'avi',
  'mov',
  'wasm',
  'pyc',
])

function isLikelyJson(path: string, text?: string): boolean {
  if (extensionOf(path) === 'json') return true
  if (!text) return false
  const trimmed = text.trim()
  return (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  )
}

export interface ResultPreviewProps {
  t: T
  path: string
  target?: FileTarget
  rpc?: WorkflowLiteRpc
  instance?: string
  desktop?: Desktop
  onClose?: () => void
  onOpenViewer?: () => void
}

export function ResultPreview(props: ResultPreviewProps): React.JSX.Element {
  const { t, path } = props
  const displayEnv = useContext(DisplayContext)
  const rpc = props.rpc ?? displayEnv?.run?.rpc
  const instance = props.instance ?? displayEnv?.run?.instance ?? ''

  const ext = extensionOf(path).toLowerCase()
  const kind = fileKindOf(path)
  const isImg = kind === 'image'
  const isBinaryExt = BINARY_EXTS.has(ext)

  const activeTarget: FileTarget | null =
    rpc && instance ? (props.target ?? { path }) : null

  const live = useRunFile(rpc as WorkflowLiteRpc, instance, activeTarget)
  const file = live.file
  const loading = live.loading
  const error = live.error

  const img = useRunImage(
    rpc as WorkflowLiteRpc,
    instance,
    isImg && activeTarget ? activeTarget : null,
  )

  const name = fileBaseName(path)
  const isTable = tableFormat(path)

  const jsonResult = useMemo(() => {
    if (!file?.text || !isLikelyJson(path, file.text)) return null
    let formatted = file.text
    try {
      const parsed = JSON.parse(file.text.trim()) as unknown
      formatted = JSON.stringify(parsed, null, 2)
    } catch {
      // 保持原始
    }
    const lines = formatted.split('\n')
    const truncated = lines.length > 200
    return {
      text: truncated ? lines.slice(0, 200).join('\n') : formatted,
      totalLines: lines.length,
      truncated,
    }
  }, [path, file?.text])

  const textResult = useMemo(() => {
    if (!file?.text || jsonResult !== null || isTable !== null) return null
    const lines = file.text.split('\n')
    const truncated = lines.length > 200
    return {
      text: truncated ? lines.slice(0, 200).join('\n') : file.text,
      totalLines: lines.length,
      truncated,
    }
  }, [file?.text, jsonResult, isTable])

  const handleDownload = (): void => {
    if (img.url !== null) {
      const a = document.createElement('a')
      a.href = img.url
      a.download = name
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      return
    }
    if (file?.text !== undefined) {
      const blob = new Blob([file.text], { type: 'text/plain;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = name
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      return
    }
    if (file?.path && props.desktop) {
      void props.desktop.open(file.path, { reveal: true })
    }
  }

  const isBinary = file?.kind === 'binary' || isBinaryExt

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '10px 12px',
        background: 'var(--wl-bg-subtle, rgba(0,0,0,0.02))',
        border: '1px solid var(--wl-border, #e2e8f0)',
        borderRadius: 8,
        fontSize: 12,
      }}
      data-testid="wl-result-preview"
    >
      {/* 顶栏信息与操作 */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          borderBottom: '1px solid var(--wl-border-subtle, rgba(0,0,0,0.06))',
          paddingBottom: 6,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <FileTag path={path} />
          <span
            style={{
              fontWeight: 600,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
            title={path}
          >
            {name}
          </span>
          {file?.size !== undefined && file.size > 0 && (
            <span style={{ fontSize: 11, color: 'var(--wl-text-sub, #64748b)', flexShrink: 0 }}>
              {formatBytes(file.size)}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          {/* 下载按钮 */}
          <button
            type="button"
            className={cx(ui.btn, ui.icon, ui.small)}
            style={{ height: 24, width: 24, padding: 0 }}
            title={t('plan.download')}
            aria-label={t('plan.download')}
            onClick={handleDownload}
            data-testid="wl-preview-download-btn"
          >
            <Icon name="download" size={13} />
          </button>
          {/* 打开/外部查看 */}
          {file?.exists && file.path && props.desktop && (
            <OpenWith t={t} desktop={props.desktop} path={file.path} compact />
          )}
          {/* 在独立模态框看 */}
          {props.onOpenViewer && (
            <button
              type="button"
              className={cx(ui.btn, ui.icon, ui.small)}
              style={{ height: 24, width: 24, padding: 0 }}
              title={t('file.view') || '打开查看框'}
              aria-label={t('file.view') || '打开查看框'}
              onClick={props.onOpenViewer}
              data-testid="wl-preview-open-modal"
            >
              <Icon name="expand" size={13} />
            </button>
          )}
          {/* 收起预览 */}
          {props.onClose && (
            <button
              type="button"
              className={cx(ui.btn, ui.icon, ui.small)}
              style={{ height: 24, width: 24, padding: 0 }}
              title={t('common.close') || '收起'}
              aria-label={t('common.close') || '收起'}
              onClick={props.onClose}
              data-testid="wl-preview-close-btn"
            >
              <Icon name="x" size={13} />
            </button>
          )}
        </div>
      </div>

      {/* 主体预览区域 */}
      {loading && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '12px 0',
            color: 'var(--wl-text-sub, #64748b)',
          }}
        >
          <span className={ui.spinner} />
          <span>{t('file.loading')}</span>
        </div>
      )}

      {error !== null && (
        <div
          style={{
            padding: '8px 10px',
            color: 'var(--wl-danger, #ef4444)',
            background: 'var(--wl-bg-danger-soft, rgba(239, 68, 68, 0.08))',
            borderRadius: 6,
          }}
        >
          {error}
        </div>
      )}

      {!loading && error === null && file !== null && !file.exists && (
        <div style={{ padding: '8px 0', color: 'var(--wl-text-sub, #64748b)', fontStyle: 'italic' }}>
          {t('file.missing') || '文件尚未生成'}
        </div>
      )}

      {/* 图片直接显示 */}
      {!loading && error === null && isImg && (
        <div
          style={{
            textAlign: 'center',
            padding: '6px',
            background: 'var(--wl-bg-canvas, rgba(0,0,0,0.03))',
            borderRadius: 6,
          }}
        >
          {img.url !== null ? (
            <img
              src={img.url}
              alt={name}
              style={{
                maxWidth: '100%',
                maxHeight: 220,
                objectFit: 'contain',
                borderRadius: 4,
                display: 'block',
                margin: '0 auto',
              }}
            />
          ) : img.error !== null ? (
            <span style={{ color: 'var(--wl-danger, #ef4444)' }}>{img.error}</span>
          ) : (
            <span className={ui.spinner} />
          )}
        </div>
      )}

      {/* CSV / TSV 前 50 行表格 */}
      {!loading && error === null && !isImg && isTable !== null && file?.text !== undefined && (
        <div
          style={{
            maxHeight: 260,
            overflow: 'auto',
            border: '1px solid var(--wl-border, #e2e8f0)',
            borderRadius: 6,
          }}
        >
          <DataTable t={t} text={file.text} format={isTable} maxRows={50} compact />
        </div>
      )}

      {/* JSON 格式化预览 */}
      {!loading && error === null && !isImg && isTable === null && jsonResult !== null && (
        <div>
          <pre
            style={{
              margin: 0,
              padding: '8px 10px',
              maxHeight: 240,
              overflow: 'auto',
              fontFamily: 'var(--wl-font-mono, monospace)',
              fontSize: 11,
              lineHeight: 1.45,
              background: 'var(--wl-bg-canvas, rgba(0,0,0,0.03))',
              borderRadius: 6,
              whiteSpace: 'pre',
            }}
          >
            {jsonResult.text}
          </pre>
          {jsonResult.truncated && (
            <p style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--wl-text-sub, #64748b)' }}>
              仅预览前 200 行（共 {jsonResult.totalLines} 行）
            </p>
          )}
        </div>
      )}

      {/* 文本前 200 行 */}
      {!loading && error === null && !isImg && isTable === null && jsonResult === null && textResult !== null && (
        <div>
          <pre
            style={{
              margin: 0,
              padding: '8px 10px',
              maxHeight: 240,
              overflow: 'auto',
              fontFamily: 'var(--wl-font-mono, monospace)',
              fontSize: 11,
              lineHeight: 1.45,
              background: 'var(--wl-bg-canvas, rgba(0,0,0,0.03))',
              borderRadius: 6,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
            }}
          >
            {textResult.text}
          </pre>
          {textResult.truncated && (
            <p style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--wl-text-sub, #64748b)' }}>
              仅预览前 200 行（共 {textResult.totalLines} 行）
            </p>
          )}
        </div>
      )}

      {/* 二进制或超大文件 */}
      {!loading && error === null && !isImg && (isBinary || file?.kind === 'tooLarge') && (
        <div
          style={{
            padding: '10px 12px',
            background: 'var(--wl-bg-canvas, rgba(0,0,0,0.03))',
            borderRadius: 6,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--wl-text-sub, #64748b)' }}>
            <Icon name="file" size={14} />
            <span>
              {file?.kind === 'tooLarge'
                ? `文件过大 (${formatBytes(file.size)})，不直接展示内容`
                : `二进制文件 (${formatBytes(file?.size ?? 0)})`}
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className={cx(ui.btn, ui.small, ui.primary)}
              onClick={handleDownload}
              data-testid="wl-binary-download-btn"
            >
              <Icon name="download" size={13} />
              <span>{t('plan.download')}</span>
            </button>
            {file?.exists && file.path && props.desktop && (
              <OpenWith t={t} desktop={props.desktop} path={file.path} />
            )}
          </div>
        </div>
      )}
    </div>
  )
}

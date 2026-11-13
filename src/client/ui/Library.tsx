/**
 * dsh-workflow-lite — 步骤库（左侧浮动面板）。
 *
 * 两种手势，各管一件事：
 * - **拖**：拖到画布上哪里，步骤就落在哪里。往图里加东西只有这一条路（和右侧面板里那个
 *   明确写着「添加到画布」的按钮）——单击加节点落点不明确，容易误加。
 * - **点**：在右侧面板里看它。常用步骤只读；我的步骤可以改、可以删。
 *
 * 支持按名称/描述全局过滤，支持分组收起/展开并记忆状态：
 * - 基础（空白、资源、输入、记忆）
 * - 常用步骤（侦察、实现、审查、修复、汇总）
 * - Skills 分类展示区（Bio 技能、CADD 技能、未分类技能）
 * - MCP 与 DSH 插件分类展示区（DSH 插件、MCP 工具）
 * - 我的步骤（磁盘模板）
 *
 * @module @xiaoso/dsh-workflow-lite/client/ui/Library
 */

import { Fragment, useEffect, useMemo, useState } from 'react'
import { appearanceOf, presetAppearance } from '../../shared/appearance.ts'
import type { TemplateEntry } from '../../shared/types.ts'
import type {
  CatalogSkillBucket,
  CatalogSkillItem,
  CatalogSkillsResponse,
  CatalogToolsResponse,
} from '../../shared/wire.ts'
import type { HostAccess } from '../app/host.ts'
import type { T } from '../i18n.ts'
import {
  BUILTIN_PRESETS,
  DND_MIME,
  encodeStepSource,
  type LibraryFocus,
  type StepPreset,
  type StepSource,
  skillToPreset,
  toolToPreset,
} from '../model/library.ts'
import { Icon } from './Icon.tsx'
import css from './library.module.css'
import { FadeMark, FadeText, Presence } from './motion.tsx'
import { cx } from './primitives.tsx'
import { StepMark } from './StepMark.tsx'
import ui from './ui.module.css'

type Section = string

const SECTIONS_KEY = 'workflow-lite.library.collapsed'

const DOMAIN_TITLES: Record<string, string> = {
  bio: 'Bio',
  galaxy: 'Galaxy',
  cadd: 'CADD',
  workspace: '工作区与内置',
  custom: '自定义来源',
  other: '其他扩展',
}

function domainOfBucket(key: CatalogSkillBucket): string {
  if (key.startsWith('bio-')) return 'bio'
  if (key.startsWith('galaxy')) return 'galaxy'
  if (key === 'cadd') return 'cadd'
  if (key === 'project' || key === 'user' || key === 'bundled' || key === 'runtime') return 'workspace'
  if (key === 'custom') return 'custom'
  return 'other'
}

const BUCKET_TITLES: Record<CatalogSkillBucket, string> = {
  project: '项目技能',
  user: '用户技能',
  bundled: '内置技能',
  runtime: '运行时技能',
  'bio-qc': 'Bio · 质控与修剪',
  'bio-align': 'Bio · 比对',
  'bio-quant': 'Bio · 定量',
  'bio-single-cell': 'Bio · 单细胞',
  'bio-variant': 'Bio · 变异',
  'bio-assembly': 'Bio · 组装',
  'bio-annotation': 'Bio · 注释',
  'bio-epi': 'Bio · 表观',
  'bio-meta': 'Bio · 宏基因组',
  'bio-viz': 'Bio · 可视化',
  'bio-other': 'Bio · 其他',
  cadd: 'CADD',
  galaxy: 'Galaxy 工具',
  'galaxy-qc': 'Galaxy · 质控',
  'galaxy-align': 'Galaxy · 比对',
  'galaxy-quant': 'Galaxy · 定量',
  'galaxy-single-cell': 'Galaxy · 单细胞',
  'galaxy-variant': 'Galaxy · 变异',
  'galaxy-assembly': 'Galaxy · 组装',
  'galaxy-annotation': 'Galaxy · 注释',
  'galaxy-epi': 'Galaxy · 表观',
  'galaxy-meta': 'Galaxy · 宏基因组',
  'galaxy-viz': 'Galaxy · 可视化',
  'galaxy-other': 'Galaxy · 其他',
  custom: '自定义来源',
  other: '其他来源',
}

function readCollapsed(): Section[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(SECTIONS_KEY) ?? '[]')
    return Array.isArray(parsed)
      ? parsed.filter((value): value is Section => typeof value === 'string')
      : []
  } catch {
    // 读不懂或读不了：全展开。折叠状态是便利不是事实，不该为它让整栏打不开。
    return []
  }
}

function writeCollapsed(collapsed: readonly Section[]): void {
  try {
    window.localStorage.setItem(SECTIONS_KEY, JSON.stringify(collapsed))
  } catch {
    // 偏好持久化是尽力而为。
  }
}

function matchText(text: string | undefined, search: string): boolean {
  return search === '' || (text?.toLowerCase().includes(search) ?? false)
}

function matchPreset(preset: StepPreset, search: string, t: T): boolean {
  if (search === '') return true
  const title = preset.label ?? t(preset.labelKey)
  const desc = preset.desc ?? t(preset.descKey)
  const id = preset.id
  const group = preset.group ?? ''
  return (
    matchText(title, search) ||
    matchText(desc, search) ||
    matchText(id, search) ||
    matchText(group, search)
  )
}

function Item(props: {
  source: StepSource
  /** 左边的图标块。 */
  mark: React.ReactNode
  title: string
  desc: string
  sub?: string
  active: boolean
  /** 坏了的模板拖不进图，但还能点开来看、来改。 */
  draggable?: boolean
  badge?: string
  testId: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      className={cx(css.item, ui.fillOn)}
      draggable={props.draggable !== false}
      data-broken={props.draggable === false}
      data-testid={props.testId}
      data-on={props.active}
      aria-pressed={props.active}
      onDragStart={(event) => {
        if (props.draggable === false) {
          event.preventDefault()
          return
        }
        event.dataTransfer.setData(DND_MIME, encodeStepSource(props.source))
        event.dataTransfer.effectAllowed = 'copy'
      }}
      onClick={props.onClick}
    >
      {props.mark}
      <span className={css.itemText}>
        <FadeText className={css.itemTitle} text={props.title} on={props.active} />
        <span className={css.itemDesc}>{props.desc}</span>
        {props.sub !== undefined && <span className={css.itemSub}>{props.sub}</span>}
      </span>
      {props.badge !== undefined && <span className={css.itemBadge}>{props.badge}</span>}
      <span className={css.grip} aria-hidden="true">
        ⋮⋮
      </span>
    </button>
  )
}

/** 只能拖、点了只提示「拖过去」的条目（资源、用户输入、即用技能等）。 */
function DragOnly(props: {
  source: StepSource
  mark: React.ReactNode
  title: string
  desc: string
  badge?: string
  testId: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      className={css.item}
      draggable
      data-testid={props.testId}
      onDragStart={(event) => {
        event.dataTransfer.setData(DND_MIME, encodeStepSource(props.source))
        event.dataTransfer.effectAllowed = 'copy'
      }}
      onClick={props.onClick}
    >
      {props.mark}
      <span className={css.itemText}>
        <span className={css.itemTitle}>{props.title}</span>
        <span className={css.itemDesc}>{props.desc}</span>
      </span>
      {props.badge !== undefined && <span className={css.itemBadge}>{props.badge}</span>}
      <span className={css.grip} aria-hidden="true">
        ⋮⋮
      </span>
    </button>
  )
}

function SectionHead(props: {
  label: string
  /** 这一节里有几项。 */
  count: number
  open: boolean
  onToggle: () => void
  testId: string
  action?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className={css.sectionHead}>
      <button
        type="button"
        className={css.sectionToggle}
        aria-expanded={props.open}
        data-testid={props.testId}
        onClick={props.onToggle}
      >
        <Icon name="chevronDown" size={13} />
        <span>{props.label}</span>
        <span className={css.sectionCount} data-testid={`${props.testId}-count`}>
          {props.count}
        </span>
      </button>
      {props.action}
    </div>
  )
}

function DomainHead(props: {
  label: string
  /** 这一域里有几项。 */
  count: number
  open: boolean
  onToggle: () => void
  testId: string
}): React.JSX.Element {
  return (
    <div className={css.domainHead}>
      <button
        type="button"
        className={css.domainToggle}
        aria-expanded={props.open}
        data-testid={props.testId}
        onClick={props.onToggle}
      >
        <Icon name="chevronDown" size={13} />
        <span className={css.domainLabel}>{props.label}</span>
        <span className={css.domainCount} data-testid={`${props.testId}-count`}>
          {props.count}
        </span>
      </button>
    </div>
  )
}

export function Library(props: {
  t: T
  templates: readonly TemplateEntry[]
  focus: LibraryFocus | null
  onFocus: (focus: LibraryFocus) => void
  onNewStep: () => void
  onClose: () => void
  host?: HostAccess
}): React.JSX.Element {
  const { t, focus } = props
  const [hinting, setHinting] = useState(0)
  const [nudge, setNudge] = useState(0)
  const [collapsed, setCollapsed] = useState<Section[]>(readCollapsed)
  const [query, setQuery] = useState('')
  const [catalog, setCatalog] = useState<CatalogSkillsResponse | null>(null)
  const [tools, setTools] = useState<CatalogToolsResponse | null>(null)

  useEffect(() => {
    if (!props.host) {
      setCatalog({
        available: false,
        reason: '宿主服务未就绪（未提供 host 实例）',
        total: 0,
        raw: 0,
        complete: false,
        items: [],
        buckets: [],
        problems: [{ kind: 'no-host', message: '宿主服务未就绪（未提供 host 实例）' }],
      })
      return
    }
    let live = true
    props.host.catalogSkills().then(
      (res) => {
        if (!live) return
        setCatalog(res)
      },
      (err) => {
        if (!live) return
        const reason = err instanceof Error ? err.message : String(err)
        setCatalog({
          available: false,
          reason: `读取技能目录失败：${reason}`,
          total: 0,
          raw: 0,
          complete: false,
          items: [],
          buckets: [],
          problems: [{ kind: 'rpc-error', message: reason }],
        })
      },
    )
    return () => {
      live = false
    }
  }, [props.host])

  useEffect(() => {
    if (!props.host) {
      setTools({
        available: false,
        reason: '宿主服务未就绪（未提供 host 实例）',
        total: 0,
        items: [],
        problems: [{ kind: 'no-host', message: '宿主服务未就绪（未提供 host 实例）' }],
      })
      return
    }
    let live = true
    props.host.catalogTools().then(
      (res) => {
        if (!live) return
        setTools(res)
      },
      (err) => {
        if (!live) return
        const reason = err instanceof Error ? err.message : String(err)
        setTools({
          available: false,
          reason: `读取插件工具目录失败：${reason}`,
          total: 0,
          items: [],
          problems: [{ kind: 'rpc-error', message: reason }],
        })
      },
    )
    return () => {
      live = false
    }
  }, [props.host])

  const toggle = (section: Section): void => {
    setCollapsed((current) => {
      const next = current.includes(section)
        ? current.filter((value) => value !== section)
        : [...current, section]
      writeCollapsed(next)
      return next
    })
  }

  const needle = query.trim().toLowerCase()
  const isFiltering = needle !== ''

  // 搜索时自动展开匹配项的分组
  const open = (section: Section): boolean => {
    if (isFiltering) return true
    return !collapsed.includes(section)
  }

  const matchSkill = (item: CatalogSkillItem, search: string): boolean => {
    if (search === '') return true
    return (
      matchText(item.name, search) ||
      matchText(item.description, search) ||
      matchText(item.source, search) ||
      matchText(item.whenToUse, search)
    )
  }

  // 基础条目
  const basicItems = useMemo(
    () => [
      {
        kind: 'blank' as const,
        source: { kind: 'blank' as const },
        title: t('lib.blank'),
        desc: t('lib.blankDesc'),
        mark: <StepMark look={presetAppearance('blank')} />,
        testId: 'wl-lib-blank',
      },
      {
        kind: 'resource' as const,
        source: { kind: 'resource' as const },
        title: t('lib.resource'),
        desc: t('lib.resourceDesc'),
        mark: (
          <span className={cx(ui.kind, css.fileKind)}>
            <Icon name="layers" size={15} />
          </span>
        ),
        testId: 'wl-lib-resource',
      },
      {
        kind: 'input' as const,
        source: { kind: 'input' as const },
        title: t('lib.input'),
        desc: t('lib.inputDesc'),
        mark: (
          <span className={cx(ui.kind, css.inputKind)}>
            <Icon name="ask" size={15} />
          </span>
        ),
        testId: 'wl-lib-input',
      },
      {
        kind: 'memory' as const,
        source: { kind: 'memory' as const },
        title: t('lib.memory'),
        desc: t('lib.memoryDesc'),
        mark: (
          <span className={ui.kind} data-color="amber">
            <Icon name="memory" size={15} />
          </span>
        ),
        testId: 'wl-lib-memory',
      },
    ],
    [t],
  )

  const filteredBasic = useMemo(
    () =>
      basicItems.filter((item) => matchText(item.title, needle) || matchText(item.desc, needle)),
    [basicItems, needle],
  )

  const filteredBuiltin = useMemo(
    () => BUILTIN_PRESETS.filter((p) => matchPreset(p, needle, t)),
    [needle, t],
  )

  const bucketGroups = useMemo(() => {
    if (!catalog?.available) return []
    return catalog.buckets.map((b) => {
      const allInBucket = catalog.items.filter((item) => item.bucket === b.key)
      const matched = allInBucket.filter((item) => matchSkill(item, needle))
      return {
        key: b.key,
        domain: domainOfBucket(b.key),
        title: BUCKET_TITLES[b.key] ?? b.key,
        total: allInBucket.length,
        items: matched,
      }
    })
  }, [catalog, needle])

  const visibleGroups = useMemo(
    () => bucketGroups.filter((group) => (isFiltering ? group.items.length > 0 : group.total > 0)),
    [bucketGroups, isFiltering],
  )

  const domainSections = useMemo(() => {
    const list: Array<{
      domain: string
      title: string
      count: number
      groups: typeof visibleGroups
    }> = []
    const map = new Map<
      string,
      { domain: string; title: string; count: number; groups: typeof visibleGroups }
    >()
    for (const group of visibleGroups) {
      let entry = map.get(group.domain)
      if (!entry) {
        entry = {
          domain: group.domain,
          title: DOMAIN_TITLES[group.domain] ?? group.domain,
          count: 0,
          groups: [],
        }
        map.set(group.domain, entry)
        list.push(entry)
      }
      entry.groups.push(group)
      entry.count += group.items.length
    }
    return list
  }, [visibleGroups])

  const totalFilteredSkills = useMemo(
    () => bucketGroups.reduce((acc, g) => acc + g.items.length, 0),
    [bucketGroups],
  )

  const filteredTemplates = useMemo(
    () =>
      props.templates.filter(
        (entry) =>
          matchText(entry.name, needle) ||
          matchText(entry.description, needle) ||
          matchText(entry.reason, needle),
      ),
    [props.templates, needle],
  )

  const filteredTools = useMemo(() => {
    if (!tools?.available) return []
    if (needle === '') return tools.items
    return tools.items.filter(
      (item) =>
        matchText(item.name, needle) ||
        matchText(item.description, needle) ||
        matchText(item.pluginId ?? '', needle),
    )
  }, [tools, needle])

  const totalMatches =
    filteredBasic.length +
    filteredBuiltin.length +
    totalFilteredSkills +
    filteredTools.length +
    filteredTemplates.length

  return (
    <section className={cx(ui.panel, css.library)} aria-label={t('lib.title')}>
      <header className={css.head}>
        <span className={css.title}>{t('lib.title')}</span>
        {/* 换 key 重新挂载 = 重播一次高亮。 */}
        <span className={css.hint} data-flash={hinting > 0} key={hinting}>
          {t('lib.hint')}
        </span>
        <button
          type="button"
          className={cx(ui.btn, ui.icon, ui.small)}
          data-tip={t('lib.collapse')}
          aria-label={t('lib.collapse')}
          onClick={props.onClose}
        >
          <Icon name="chevronLeft" size={15} />
        </button>
      </header>

      {/* 对账统计 */}
      <div
        className={cx(css.catalogStats, catalog && !catalog.available && css.statsUnavailable)}
        data-testid="wl-lib-stats"
      >
        {catalog === null
          ? '技能目录加载中...'
          : catalog.available
            ? `技能目录 ${catalog.total} 条（注册表合计 ${catalog.raw} 条）`
            : `技能目录不可用${catalog.reason ? `（${catalog.reason}）` : ''}`}
        {' · '}
        {tools === null
          ? '插件工具加载中...'
          : tools.available
            ? `插件工具 ${tools.total} 条`
            : `插件工具不可用${tools.reason ? `（${tools.reason}）` : ''}`}
      </div>

      {/* 搜索过滤框 */}
      <div className={css.searchBox}>
        <Icon name="search" size={13} />
        <input
          type="text"
          className={css.searchInput}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder="搜索步骤、Skill、MCP..."
          aria-label="搜索步骤库"
          data-testid="wl-lib-search"
        />
        {query !== '' && (
          <button
            type="button"
            className={css.searchClear}
            aria-label="清空搜索"
            onClick={() => setQuery('')}
          >
            <Icon name="x" size={12} />
          </button>
        )}
      </div>

      <div className={cx(css.scroll, ui.scrollFade)}>
        {/* 基础步骤 */}
        {(!isFiltering || filteredBasic.length > 0) && (
          <>
            <SectionHead
              label={t('lib.basic')}
              count={filteredBasic.length}
              open={open('basic')}
              testId="wl-lib-section-basic"
              onToggle={() => toggle('basic')}
            />
            <Presence show={open('basic')}>
              <div className={css.group}>
                {filteredBasic.map((item) =>
                  item.kind === 'blank' ? (
                    <button
                      key={item.kind}
                      type="button"
                      className={css.item}
                      draggable
                      data-testid={item.testId}
                      data-nudge={nudge === 0 ? undefined : nudge % 2}
                      onDragStart={(event) => {
                        event.dataTransfer.setData(DND_MIME, encodeStepSource(item.source))
                        event.dataTransfer.effectAllowed = 'copy'
                      }}
                      onClick={() => {
                        setNudge((value) => value + 1)
                        setHinting((value) => value + 1)
                      }}
                    >
                      {item.mark}
                      <span className={css.itemText}>
                        <span className={css.itemTitle}>{item.title}</span>
                        <span className={css.itemDesc}>{item.desc}</span>
                      </span>
                      <span className={css.grip} aria-hidden="true">
                        ⋮⋮
                      </span>
                    </button>
                  ) : (
                    <DragOnly
                      key={item.kind}
                      source={item.source}
                      mark={item.mark}
                      title={item.title}
                      desc={item.desc}
                      testId={item.testId}
                      onClick={() => setHinting((value) => value + 1)}
                    />
                  ),
                )}
              </div>
            </Presence>
          </>
        )}

        {/* 常用步骤（内置） */}
        {(!isFiltering || filteredBuiltin.length > 0) && (
          <>
            <SectionHead
              label={t('lib.builtin')}
              count={filteredBuiltin.length}
              open={open('builtin')}
              testId="wl-lib-section-builtin"
              onToggle={() => toggle('builtin')}
            />
            <Presence show={open('builtin')}>
              <div className={css.group}>
                {filteredBuiltin.map((preset) => (
                  <Item
                    key={preset.id}
                    source={{ kind: 'preset', id: preset.id }}
                    mark={<StepMark look={presetAppearance(preset.id)} />}
                    title={t(preset.labelKey)}
                    desc={t(preset.descKey)}
                    active={focus?.kind === 'preset' && focus.id === preset.id}
                    testId={`wl-lib-preset-${preset.id}`}
                    onClick={() => props.onFocus({ kind: 'preset', id: preset.id })}
                  />
                ))}
              </div>
            </Presence>
          </>
        )}

        {/* Skills 动态分组展示区 */}
        {catalog !== null && !catalog.available && (
          <div className={css.unavailableBox} data-testid="wl-lib-skills-unavailable">
            <div className={css.unavailableHead}>
              <Icon name="bug" size={13} />
              <span>技能目录不可用</span>
            </div>
            {catalog.reason && <p className={css.unavailableReason}>{catalog.reason}</p>}
            {catalog.problems && catalog.problems.length > 0 && (
              <ul className={css.problemsList} data-testid="wl-lib-skills-problems">
                {catalog.problems.map((prob) => (
                  <li key={`${prob.kind}:${prob.message}`} className={css.problemItem}>
                    <span className={css.problemKind}>[{prob.kind}]</span> {prob.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {catalog?.available && catalog.problems && catalog.problems.length > 0 && (
          <div className={css.problemsBox} data-testid="wl-lib-skills-problems">
            <div className={css.problemsHead}>
              <Icon name="bug" size={13} />
              <span>技能发现告警 ({catalog.problems.length})</span>
            </div>
            <ul className={css.problemsList}>
              {catalog.problems.map((prob) => (
                <li key={`${prob.kind}:${prob.message}`} className={css.problemItem}>
                  <span className={css.problemKind}>[{prob.kind}]</span> {prob.message}
                </li>
              ))}
            </ul>
          </div>
        )}

        {catalog?.available &&
          domainSections.map((domainSection) => {
            const domainSectionId = `domain_${domainSection.domain}`
            const domainOpen = open(domainSectionId)
            return (
              <Fragment key={domainSection.domain}>
                <DomainHead
                  label={domainSection.title}
                  count={domainSection.count}
                  open={domainOpen}
                  testId={`wl-lib-domain-${domainSection.domain}`}
                  onToggle={() => toggle(domainSectionId)}
                />
                <Presence show={domainOpen}>
                  <div className={css.domainGroup}>
                    {domainSection.groups.map((group) => {
                      const sectionId = `skill_${group.key}`
                      return (
                        <Fragment key={group.key}>
                          <SectionHead
                            label={group.title}
                            count={group.items.length}
                            open={open(sectionId)}
                            testId={`wl-lib-section-${group.key}`}
                            onToggle={() => toggle(sectionId)}
                          />
                          <Presence show={open(sectionId)}>
                            <div className={css.group}>
                              {group.items.length === 0 ? (
                                <p className={css.emptyNote}>无匹配技能</p>
                              ) : (
                                group.items.map((item) => {
                                  const preset = skillToPreset(item)
                                  const tags: string[] = []
                                  if (item.state === 'disabled') tags.push('停用')
                                  if (item.state === 'unparsed') tags.push('未解析')
                                  if (item.execution === 'static-validation-only')
                                    tags.push('社区只读')
                                  else if (item.readOnly) tags.push('只读')
                                  const badge = tags.length > 0 ? tags.join(' · ') : undefined
                                  const isDraggable = item.state !== 'disabled'
                                  const look =
                                    preset.icon !== undefined && preset.color !== undefined
                                      ? { icon: preset.icon, color: preset.color }
                                      : { icon: 'sparkle' as const, color: 'teal' as const }
                                  return (
                                    <Item
                                      key={item.id}
                                      source={{ kind: 'preset', id: preset.id }}
                                      mark={<StepMark look={look} />}
                                      title={item.name}
                                      desc={item.description}
                                      sub={`来源: ${item.source}`}
                                      active={focus?.kind === 'preset' && focus.id === preset.id}
                                      draggable={isDraggable}
                                      badge={badge}
                                      testId={`wl-lib-skill-${preset.id}`}
                                      onClick={() =>
                                        props.onFocus({ kind: 'preset', id: preset.id })
                                      }
                                    />
                                  )
                                })
                              )}
                            </div>
                          </Presence>
                        </Fragment>
                      )
                    })}
                  </div>
                </Presence>
              </Fragment>
            )
          })}

        {/* DSH 插件工具（宿主 ctx.tools 注册表；只读展示 + 可拖拽编排） */}
        {tools !== null && (tools.available || !isFiltering) && (
          <>
            <SectionHead
              label="插件工具"
              count={filteredTools.length}
              open={open('tools')}
              testId="wl-lib-section-tools"
              onToggle={() => toggle('tools')}
            />
            <Presence show={open('tools')}>
              <div className={css.group}>
                {!tools.available ? (
                  <p className={css.emptyNote}>
                    插件工具不可用（{tools.reason ?? 'ctx.tools 缺失'}）
                  </p>
                ) : filteredTools.length === 0 ? (
                  <p className={css.emptyNote}>无匹配插件工具</p>
                ) : (
                  filteredTools.map((item) => {
                    const preset = toolToPreset(item)
                    const badge =
                      item.status === 'unknown'
                        ? '来源未证实'
                        : item.status === 'disabled'
                          ? '已禁用'
                          : undefined
                    return (
                      <Item
                        key={item.id}
                        source={{ kind: 'preset', id: preset.id }}
                        mark={<StepMark look={{ icon: 'package', color: 'violet' }} />}
                        title={item.name}
                        desc={item.description}
                        sub={`来源: ${item.pluginId ?? 'plugin'}`}
                        active={focus?.kind === 'preset' && focus.id === preset.id}
                        draggable={item.draggable}
                        badge={badge}
                        testId={`wl-lib-tool-${preset.id}`}
                        onClick={() => props.onFocus({ kind: 'preset', id: preset.id })}
                      />
                    )
                  })
                )}
              </div>
            </Presence>
          </>
        )}
        {/* 我的步骤（磁盘模板） */}
        {(!isFiltering || filteredTemplates.length > 0) && (
          <>
            <SectionHead
              label={t('lib.custom')}
              count={filteredTemplates.length}
              open={open('custom')}
              testId="wl-lib-section-custom"
              onToggle={() => toggle('custom')}
              action={
                <button
                  type="button"
                  className={cx(ui.btn, ui.icon, ui.small, ui.fillOn)}
                  data-tip={t('lib.newCustom')}
                  aria-label={t('lib.newCustom')}
                  data-testid="wl-lib-new"
                  data-on={focus?.kind === 'new'}
                  onClick={props.onNewStep}
                >
                  <FadeMark on={focus?.kind === 'new'}>
                    <Icon name="plus" size={15} />
                  </FadeMark>
                </button>
              }
            />
            <Presence show={open('custom')}>
              <div className={css.group}>
                {filteredTemplates.length === 0 ? (
                  <p className={css.emptyNote}>{t('lib.customEmpty')}</p>
                ) : (
                  filteredTemplates.map((entry) => (
                    <Item
                      key={entry.name}
                      source={{ kind: 'template', name: entry.name }}
                      mark={
                        entry.icon === undefined && entry.color === undefined ? (
                          <span className={ui.kind}>
                            <Icon name="bookmark" size={15} />
                          </span>
                        ) : (
                          <StepMark look={appearanceOf(entry.name, entry)} />
                        )
                      }
                      title={entry.name}
                      desc={
                        entry.invalid === true
                          ? (entry.reason ?? t('lib.broken'))
                          : (entry.description ?? t('lib.noDescription'))
                      }
                      active={focus?.kind === 'template' && focus.name === entry.name}
                      draggable={entry.invalid !== true}
                      testId={`wl-lib-template-${entry.name}`}
                      onClick={() => props.onFocus({ kind: 'template', name: entry.name })}
                    />
                  ))
                )}
              </div>
            </Presence>
          </>
        )}

        {/* 搜索无结果时的友好提示 */}
        {isFiltering && totalMatches === 0 && (
          <p className={css.emptyNote}>未找到匹配的步骤或技能</p>
        )}
      </div>
    </section>
  )
}

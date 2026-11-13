/**
 * dsh-workflow-lite — DSH 宿主插件工具数据源与目录发现。
 *
 * 【官方宿主源码核对与接口位置记录】
 * 1. 工具注册表服务 (ToolRuntime):
 *    - 接口与声明: `node_modules/@deepseek-ai/dsh-tools/lib/types/index.d.ts` (L33-35 `interface Context { tools: ToolRuntime }`)
 *    - 工具模式获取: `node_modules/@deepseek-ai/dsh-tools/lib/types/index.d.ts` (L712 `schemas(scope?: ScopeKey): ToolSchema[]`)
 *    - 工具定义检索: `node_modules/@deepseek-ai/dsh-tools/lib/types/index.d.ts` (L691 `get(name: string, scope?: ScopeKey): ToolDefinition | undefined`)
 *    - 运行时实现: `node_modules/@deepseek-ai/dsh-tools/lib/index.js` (L2760 `var ToolRuntime = class extends Service`, L3119-3121 `schemas(scope)`)
 *    - 工具模式类型: `node_modules/@deepseek-ai/dsh-llm/lib/types/types.d.ts` (L472-483 `interface ToolSchema`)
 * 2. 宿主插件加载器 (Loader):
 *    - 声明与注入: `node_modules/.pnpm/node_modules/@deepseek-ai/cordis-plugin-loader/lib/types/index.d.ts` (L38-40 `interface Context { loader: Loader }`)
 *    - 插件条目发现: `node_modules/.pnpm/node_modules/@deepseek-ai/cordis-plugin-loader/lib/types/config/entry.d.ts` (L6-19 `EntryOptions`, L21-30 `Entry`)
 *
 * 【展示、可拖、可调用状态模型】
 * - 展示状态 (Display): 宿主工具注册表中当前可见且属于插件来源的工具进左侧 Quick Start 步骤库列表。
 *   展示条目名称、来源标记 (source: "plugin")、描述文本及公开输入参数摘要。
 * - 可拖状态 (Draggable): 来源验证通过的插件工具 (`status: "available"`) 可被拖拽至画布。
 *   拖入画布生成步骤节点，Prompt 与步骤说明预填该插件工具的使用规范；若来源未证实 (`status: "unknown"`) 则禁用拖拽或做降级标记。
 * - 可调用状态 (Callable): 画布编排阶段本插件不直接调用工具；在工作流实例由模型执行时，由宿主代理根据
 *   DSH 权限/沙箱策略与用户审批流程向 `ctx.tools.execute()` 进行安全派发。
 *
 * @module @xiaoso/dsh-workflow-lite/host/catalog/pluginCatalog
 */

import type { Context } from '@deepseek-ai/cordis'
import type { ToolSchema } from '@deepseek-ai/dsh-llm'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'
// 只借类型：`ctx.tools` 的 Context 合并。
import type {} from '@deepseek-ai/dsh-tools'

/**
 * 统一步骤库条目结构（按真实来源标识构造）。
 */
export interface PluginCatalogEntry {
  /** 稳定标识：`plugin:<toolName>` */
  id: string
  /** 真实来源固定为 plugin */
  source: 'plugin'
  /** 工具公开注册名称 */
  name: string
  /** 工具功能描述（面向模型与用户的展示文本） */
  description: string
  /**
   * 状态：
   * - available: 来源经宿主 Loader 或已知命名空间证实，可展示且可拖拽
   * - unknown: 可见但无法证实插件来源，显式标未知（不从内存 mock 猜测）
   * - disabled: 插件或工具处于禁用/受限状态
   */
  status: 'available' | 'unknown' | 'disabled'
  /** 工具输入参数 JSON Schema（已剔除隐私与内部敏感字段） */
  schema?: Record<string, unknown>
  /** 经证实归属的插件 ID 或模块名 */
  pluginId?: string
}

/**
 * 插件工具三种维度的状态说明。
 */
export interface PluginToolStatusDetails {
  /** 展示状态 */
  display: 'visible' | 'hidden'
  /** 可拖状态：是否可被拖入画布成为工作流步骤 */
  draggable: boolean
  /** 可调用状态：执行期调用权限模式说明 */
  callable: 'executable' | 'approval_required' | 'restricted' | 'unsupported'
  /** 状态综合说明 */
  summary: string
}

/**
 * 查询配置选项。
 */
export interface PluginCatalogOptions {
  /** Agent 作用域（如存在，按作用域视图查询工具；默认全局） */
  scope?: ScopeKey
  /** 是否包含无法核实明确插件包名的候选条目（默认包含但标记 status: "unknown"） */
  includeUnknown?: boolean
}

/**
 * DSH 内置核心工具清单（必须从插件目录中排除）。
 * 核对自 DSH profiles 与官方核心扩展包：
 * - `@deepseek-ai/dsh-tool-fs`: read, write, edit
 * - `@deepseek-ai/dsh-tool-fs-search`: glob, grep
 * - `@deepseek-ai/dsh-tool-bash` / `@deepseek-ai/dsh-tool-pwsh`: bash, pwsh
 * - `@deepseek-ai/dsh-tool-web`: web_search, web_fetch
 * - `@deepseek-ai/dsh-tool-ask-user`: ask_user_question
 * - `@deepseek-ai/dsh-plan-mode`: exit_plan_mode
 * - `@deepseek-ai/dsh-tool-todo`: todo_write
 * - `@deepseek-ai/dsh-tool-skill`: skill
 * - `@deepseek-ai/dsh-tools`: run_code (PTC 模式内部保留传输通道)
 * - `@xiaoso/dsh-workflow-lite`: workflow_lite (本插件自身工具)
 * - 核心团队与委派: subagent, subagent_fork, team_task_*, list_agents, send_message, wait_agent, interrupt_agent, spawn_teammate, list_subagent_models, team_autopilot_status
 * - 延迟调度工具: tool_search, defer_execute_tool
 */
export const CORE_BUILTIN_TOOL_NAMES: ReadonlySet<string> = new Set([
  'read',
  'write',
  'edit',
  'glob',
  'grep',
  'bash',
  'pwsh',
  'web_search',
  'web_fetch',
  'ask_user_question',
  'exit_plan_mode',
  'todo_write',
  'skill',
  'run_code',
  'workflow_lite',
  'subagent',
  'subagent_fork',
  'team_task_create',
  'team_task_update',
  'team_task_list',
  'team_task_get',
  'list_agents',
  'send_message',
  'wait_agent',
  'interrupt_agent',
  'spawn_teammate',
  'list_subagent_models',
  'team_autopilot_status',
  'tool_search',
  'defer_execute_tool',
])

/**
 * 判断是否为 MCP 工具（前缀 `mcp__` 或 `mcp_`）。
 * MCP 工具由专门的 MCP 数据源接入，不作为普通 DSH 插件归类。
 */
export function isMcpToolName(name: string): boolean {
  return name.startsWith('mcp__') || name.startsWith('mcp_')
}

/**
 * 隐私与敏感参数字段黑名单。
 * 绝对不读取、不向前端暴露隐私参数或环境凭证。
 */
const SENSITIVE_PARAMETER_KEYS: ReadonlySet<string> = new Set([
  'token',
  'secret',
  'password',
  'apikey',
  'api_key',
  'credential',
  'auth',
  'privatekey',
  'private_key',
])

/**
 * 对公开工具的 JSON Schema 进行只读投影与脱敏过滤。
 * 不读取任何敏感值，只提取供步骤库展示与连线匹配所需的公开结构。
 */
function sanitizePublicSchema(raw: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (raw === undefined || typeof raw !== 'object' || raw === null) return undefined
  const schemaCopy: Record<string, unknown> = {}
  if (typeof raw.type === 'string') schemaCopy.type = raw.type
  if (typeof raw.description === 'string') schemaCopy.description = raw.description

  const properties = raw.properties
  if (typeof properties === 'object' && properties !== null && !Array.isArray(properties)) {
    const cleanProps: Record<string, unknown> = {}
    for (const [key, propDef] of Object.entries(properties as Record<string, unknown>)) {
      const lower = key.toLowerCase()
      if (SENSITIVE_PARAMETER_KEYS.has(lower)) continue
      if (typeof propDef === 'object' && propDef !== null) {
        cleanProps[key] = {
          type: (propDef as { type?: unknown }).type,
          description: (propDef as { description?: unknown }).description,
          default: (propDef as { default?: unknown }).default,
        }
      }
    }
    schemaCopy.properties = cleanProps
  }

  if (Array.isArray(raw.required)) {
    schemaCopy.required = (raw.required as unknown[]).filter(
      (k) => typeof k === 'string' && !SENSITIVE_PARAMETER_KEYS.has(k.toLowerCase()),
    )
  }

  return schemaCopy
}

/**
 * 宿主 Loader 的最小反射接口。
 * 依据 `node_modules/.pnpm/node_modules/@deepseek-ai/cordis-plugin-loader/lib/types/config/entry.d.ts`。
 */
interface LoaderLike {
  entries(): Iterable<{
    options?: {
      id?: string
      name?: string
      disabled?: boolean | null
    }
  }>
}

/**
 * 尝试从宿主 Context 获取已知加载插件集合。
 * 返回插件标识列表（包名或 entry id）。
 */
function resolveLoadedPluginMap(ctx: Context): Map<string, { id: string; name: string; disabled: boolean }> {
  const pluginMap = new Map<string, { id: string; name: string; disabled: boolean }>()
  const loader = (ctx as unknown as { loader?: LoaderLike }).loader
  if (loader && typeof loader.entries === 'function') {
    try {
      for (const entry of loader.entries()) {
        const opt = entry.options
        if (!opt || !opt.name) continue
        const id = opt.id ?? opt.name
        const record = {
          id,
          name: opt.name,
          disabled: Boolean(opt.disabled),
        }
        pluginMap.set(id, record)
        pluginMap.set(opt.name, record)
      }
    } catch {
      // 容错降级：不影响公开工具读取
    }
  }
  return pluginMap
}

/**
 * 根据工具公开名称解析已证实的插件来源。
 * 遵循严格原则：排除无法证实来源的条目或显式标未知，不从内存 mock 谎称全量。
 */
function inferPluginProvenance(
  toolName: string,
  pluginMap: Map<string, { id: string; name: string; disabled: boolean }>,
): { pluginId?: string; isConfirmed: boolean; disabled: boolean } {
  // 1. 尝试前缀关联（例如 sws_*, deck_*, author_* 等领域插件）
  for (const [key, info] of pluginMap.entries()) {
    const normalizedKey = key.toLowerCase()
    if (
      normalizedKey.includes(toolName.toLowerCase()) ||
      toolName.toLowerCase().startsWith(normalizedKey.replace(/^@deepseek-ai\/dsh-/, '').replace(/^dsh-/, ''))
    ) {
      return { pluginId: info.id, isConfirmed: true, disabled: info.disabled }
    }
  }

  // 2. 常见官方宿主插件命名约定推断
  if (toolName.startsWith('sws_')) {
    const swsPlugin = pluginMap.get('delegation-policy') || pluginMap.get('sws')
    return { pluginId: swsPlugin?.id ?? 'sws', isConfirmed: swsPlugin !== undefined, disabled: Boolean(swsPlugin?.disabled) }
  }
  if (toolName.startsWith('deck_')) {
    const deckPlugin = pluginMap.get('deck') || pluginMap.get('dsh-mattskillsdeck')
    return { pluginId: deckPlugin?.id ?? 'deck', isConfirmed: deckPlugin !== undefined, disabled: Boolean(deckPlugin?.disabled) }
  }
  if (toolName.startsWith('author_')) {
    const authorPlugin = pluginMap.get('dsh-author-bridge')
    return { pluginId: authorPlugin?.id ?? 'dsh-author-bridge', isConfirmed: authorPlugin !== undefined, disabled: Boolean(authorPlugin?.disabled) }
  }
  if (toolName === 'memory_semantic_search') {
    const searchPlugin = pluginMap.get('dsh-semantic-search')
    return { pluginId: searchPlugin?.id ?? 'dsh-semantic-search', isConfirmed: searchPlugin !== undefined, disabled: Boolean(searchPlugin?.disabled) }
  }

  // 3. 无法证实来源：绝不虚构
  return { pluginId: undefined, isConfirmed: false, disabled: false }
}

/**
 * 通过 DSH 宿主公开工具注册表发现当前可见的插件工具。
 *
 * 核心保障：
 * - 仅访问公开接口 `ctx.tools.schemas(scope)`，不调用工具，不触发真实执行副作用。
 * - 排除内置核心工具与 MCP 工具。
 * - 过滤隐私/敏感参数。
 * - 无法证实来源的条目标记为 unknown，不伪造全量数据。
 *
 * @param ctx 宿主 Cordis 上下文
 * @param options 可选配置（作用域、过滤偏好）
 * @returns 构造的 JSON 插件条目清单
 */
export function discoverPluginTools(
  ctx: Context,
  options: PluginCatalogOptions = {},
): PluginCatalogEntry[] {
  const toolsService = ctx.tools
  if (!toolsService || typeof toolsService.schemas !== 'function') {
    // 若当前宿主未挂载 tools 服务，如实返回空，不伪造内存 mock
    return []
  }

  const rawSchemas: ToolSchema[] = toolsService.schemas(options.scope)
  const pluginMap = resolveLoadedPluginMap(ctx)
  const entries: PluginCatalogEntry[] = []

  for (const schema of rawSchemas) {
    const name = schema.name
    // 排除核心内置工具
    if (CORE_BUILTIN_TOOL_NAMES.has(name)) continue
    // 排除 MCP 工具
    if (isMcpToolName(name)) continue

    const { pluginId, isConfirmed, disabled } = inferPluginProvenance(name, pluginMap)

    let status: PluginCatalogEntry['status'] = 'available'
    if (disabled) {
      status = 'disabled'
    } else if (!isConfirmed) {
      status = 'unknown'
      if (options.includeUnknown === false) continue
    }

    entries.push({
      id: `plugin:${name}`,
      source: 'plugin',
      name,
      description: schema.description ?? '',
      status,
      schema: sanitizePublicSchema(schema.parameters),
      pluginId,
    })
  }

  return entries
}

/**
 * 对插件条目的展示、可拖、可调用状态做深度解析。
 */
export function getPluginToolStatus(
  tool: PluginCatalogEntry | string,
  _ctx?: Context,
): PluginToolStatusDetails {
  const status = typeof tool === 'string' ? 'available' : tool.status
  const name = typeof tool === 'string' ? tool : tool.name

  switch (status) {
    case 'available':
      return {
        display: 'visible',
        draggable: true,
        callable: 'executable',
        summary: `插件工具「${name}」已由宿主加载且来源可信，可在步骤库展示并拖拽至画布，执行期由宿主根据安全策略调度。`,
      }
    case 'disabled':
      return {
        display: 'visible',
        draggable: false,
        callable: 'restricted',
        summary: `插件工具「${name}」所属插件处于禁用状态，仅作展示，不可拖拽且执行期拒绝调用。`,
      }
    case 'unknown':
    default:
      return {
        display: 'visible',
        draggable: false,
        callable: 'approval_required',
        summary: `插件工具「${name}」在宿主注册表中可见，但尚未证实插件包名归属；禁止直接拖拽编排，避免不可重现的工作流。`,
      }
  }
}

/**
 * 供给 Lead（主调度者 / 编排聚合器）的宿主插件数据源合流接口。
 * 完全独立且零侵入，不篡改已有共享入口。
 */
export interface PluginCatalogSource {
  /** 发现全部可见插件工具条目 */
  list(scope?: ScopeKey): PluginCatalogEntry[]
  /** 按工具名称查询单个插件工具条目 */
  get(name: string, scope?: ScopeKey): PluginCatalogEntry | undefined
  /** 获取工具的三态剖析信息 */
  getStatusDetails(entryOrName: PluginCatalogEntry | string): PluginToolStatusDetails
}

/**
 * 创建独立插件数据源实例，供 Lead 合流使用。
 */
export function createPluginCatalogSource(ctx: Context): PluginCatalogSource {
  return {
    list(scope?: ScopeKey): PluginCatalogEntry[] {
      return discoverPluginTools(ctx, { scope })
    },
    get(name: string, scope?: ScopeKey): PluginCatalogEntry | undefined {
      const all = discoverPluginTools(ctx, { scope })
      return all.find((item) => item.name === name || item.id === name || item.id === `plugin:${name}`)
    },
    getStatusDetails(entryOrName: PluginCatalogEntry | string): PluginToolStatusDetails {
      return getPluginToolStatus(entryOrName, ctx)
    },
  }
}

/**
 * dsh-workflow-lite — 步骤库的技能目录：以官方 `ctx.skills` 注册表为准的全量发现。
 *
 * 与 `hostFs.listSkills` 的区别只在**口径**：
 * - `hostFs.listSkills` 服务于「选一个 skill 去执行」，因此只留 `modelInvocable` 的条目；
 * - 这里服务于「步骤库展示」，停用、只读、内置、provider 注册的都要看得见，各自带真实状态。
 *
 * 三条硬约束（对应 2026-11-10-spec-skill-node-catalog.md 第 1.2 / 7.1 节）：
 * 1. 只读：只调注册表的 list / observe，不写任何源文件，不改变 skill-hub 的启停状态；
 * 2. 不臆造：不猜科学类型、不补默认端口、不把运行时没有的东西补成有；
 * 3. 不冒充：注册表不可用时返回 `available: false` 与原因，绝不用静态清单顶替。
 *
 * @module @xiaoso/dsh-workflow-lite/host/catalog/skillCatalog
 */

import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { isNodeRuntime } from '../../shared/model.ts'
import type { NodePorts, NodeResources, NodeRuntime, PortSpec } from '../../shared/types.ts'
import type {
  CatalogSkillBucket,
  CatalogSkillItem,
  CatalogSkillsResponse,
} from '../../shared/wire.ts'
import type { SkillView, SkillViewer } from '../hostFs.ts'

/** 一条 skill 的摘要（注册表 `list()` / `observe()` 给的那几样，按形状收窄）。 */
interface SkillSummaryLike {
  name: string
  description: string
  source: string
  path?: string
  whenToUse?: string
  provider?: string
  invocation: { modelInvocable: boolean; userInvocable?: boolean }
}

/** 注册表读到的那一点：`observe` 可能没有（旧宿主），`list` 一定有。 */
interface CatalogLister {
  list(options: { cwd?: string; scope?: object }): Promise<readonly SkillSummaryLike[]>
  observe?(options: {
    cwd?: string
    scope?: object
  }): Promise<{ skills: readonly SkillSummaryLike[]; complete: boolean }>
}

/** 分组固定顺序：越靠前越「近」，内置与运行时排在后面。 */
export const BUCKETS: readonly CatalogSkillBucket[] = [
  'project',
  'user',
  'bundled',
  'runtime',
  'bio-qc',
  'bio-align',
  'bio-quant',
  'bio-single-cell',
  'bio-variant',
  'bio-assembly',
  'bio-annotation',
  'bio-epi',
  'bio-meta',
  'bio-viz',
  'bio-other',
  'cadd',
  'galaxy',
  'galaxy-qc',
  'galaxy-align',
  'galaxy-quant',
  'galaxy-single-cell',
  'galaxy-variant',
  'galaxy-assembly',
  'galaxy-annotation',
  'galaxy-epi',
  'galaxy-meta',
  'galaxy-viz',
  'galaxy-other',
  'custom',
  'other',
]

/** 注册表的 `source` 原值映射到展示分组；认不出来的进 other，不猜。 */
function bioBucketOf(name: string): CatalogSkillBucket {
  const n = name.toLowerCase()
  if (/(fastp|fastq|fastqc|multiqc|trim|adapter|\bqc\b)/.test(n)) return 'bio-qc'
  if (/(hisat|samtools|bwa|minimap|bowtie|align|bam|star)/.test(n)) return 'bio-align'
  if (/(featurecounts|salmon|kallisto|rsem|quant|count|rna|deseq|edger|expression|pathway|deg|enrichment|gsea|matrix|transcriptome|wgcna|systems-biology|metabolic|flux-balance|cobra)/.test(n)) return 'bio-quant'
  if (/(scanpy|seurat|cellranger|single|scrna|anndata|spatial|visium|xenium|cosmx|stereoseq|cytometry|cytof|facs)/.test(n)) return 'bio-single-cell'
  if (/(gatk|bcftools|freebayes|variant|vcf|snp|crispr|gwas|causal|colocaliz|mendel|population-genetics|phasing|imputation|linkage|ancestry)/.test(n)) return 'bio-variant'
  if (/(spades|megahit|flye|assemble|assembly|contig|genome|phylo|evolution|synteny|ortholog|comparative-genomics)/.test(n)) return 'bio-assembly'
  if (/(prokka|eggnog|annotat|annotation|clinical|clinvar|acmg|database|entrez|ncbi|ensembl|biomart|geo)/.test(n)) return 'bio-annotation'
  if (/(macs|chip|atac|methyl|epigen)/.test(n)) return 'bio-epi'
  if (/(kraken|metaphlan|qiime|microbiome|metagen)/.test(n)) return 'bio-meta'
  if (/(igv|plot|heatmap|visual|track)/.test(n)) return 'bio-viz'
  return 'bio-other'
}

/** Galaxy 工具细分分组映射（按关键词匹配工具名）。 */
export function galaxyBucketOf(name: string): CatalogSkillBucket {
  const n = (name ?? '').toLowerCase()
  if (/(fastp|fastqc|multiqc|trim)/.test(n)) return 'galaxy-qc'
  if (/(bwa|hisat2|star|minimap|bowtie|samtools)/.test(n)) return 'galaxy-align'
  if (/(featurecounts|salmon|kallisto|rsem|count)/.test(n)) return 'galaxy-quant'
  if (/(scanpy|seurat|cellranger)/.test(n)) return 'galaxy-single-cell'
  if (/(gatk|bcftools|freebayes|vcf)/.test(n)) return 'galaxy-variant'
  if (/(spades|megahit|flye)/.test(n)) return 'galaxy-assembly'
  if (/(prokka|eggnog|annotat)/.test(n)) return 'galaxy-annotation'
  if (/(macs|chip|atac|methyl)/.test(n)) return 'galaxy-epi'
  if (/(kraken|metaphlan|qiime)/.test(n)) return 'galaxy-meta'
  if (/(igv|plot|heatmap)/.test(n)) return 'galaxy-viz'
  return 'galaxy-other'
}

/** 注册表的 `source` 原值映射到展示分组；认不出来的进 other，不猜。 */
function bucketOf(source: string, name: string): CatalogSkillBucket {
  const lower = (name ?? '').toLowerCase()
  const src = (source ?? '').toLowerCase()
  if (src === 'galaxy' || lower.startsWith('galaxy-')) return galaxyBucketOf(lower)
  if (lower.startsWith('cadd-') || src.includes('cadd')) return 'cadd'
  if (lower.startsWith('bio-') || src === 'community-bio') return bioBucketOf(lower)
  switch (source) {
    case 'project-dsh':
    case 'project-agents':
      return 'project'
    case 'user-dsh':
    case 'user-agents':
      return 'user'
    case 'bundled':
      return 'bundled'
    case 'runtime':
      return 'runtime'
    case 'custom':
      return 'custom'
    default:
      return 'other'
  }
}

function slash(value: string): string {
  return value.replace(/\\/g, '/')
}

/** 一条摘要 → 目录条目；缺正文与描述才算 unparsed，不因为有 path 就当解析成功。 */
function toItem(skill: SkillSummaryLike): CatalogSkillItem {
  const userInvocable = skill.invocation?.userInvocable ?? true
  // 规范 5.1.2：modelInvocable === false 即已停用（画布不能加入执行流），与
  // userInvocable 无关——用户可手动唤起不等于模型能编排它。
  const state: CatalogSkillItem['state'] =
    (skill.description ?? '').trim() === '' && skill.path === undefined
      ? 'unparsed'
      : (skill.invocation?.modelInvocable ?? true)
        ? 'available'
        : 'disabled'
  return {
    id: `skill:${skill.name}`,
    name: skill.name,
    description: skill.description,
    ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
    source: skill.source,
    bucket: bucketOf(skill.source, skill.name),
    ...(skill.path === undefined ? {} : { path: slash(skill.path) }),
    provider: skill.provider ?? 'unknown',
    modelInvocable: skill.invocation?.modelInvocable ?? true,
    userInvocable,
    state,
    readOnly: skill.source !== 'runtime',
    execution:
      skill.source === 'custom' || skill.source === 'community-bio'
        ? 'static-validation-only'
        : 'runnable',
    runnable: false,
  }
}

export interface SkillCatalogRequest {
  cwd?: string
  session?: string
}

/**
 * 列步骤库要用的技能目录。
 *
 * @param viewer - 会话作用域下的 skill 视角（`skillView.ts` 给的）；`undefined` = 宿主没装 skill 服务。
 * @param request - 工作区与会话；给了会话就按那个 agent 的预设看。
 */
export async function listSkillCatalog(
  viewer: SkillViewer | undefined,
  request: SkillCatalogRequest,
): Promise<CatalogSkillsResponse> {
  if (viewer === undefined) return unavailable('这个 DSH 没装 skill 服务（ctx.skills 不可用）')

  let view: SkillView | undefined
  try {
    view = await viewer(request.session)
  } catch (error) {
    return unavailable(`读不到 skill 视角：${describe(error)}`)
  }
  if (view === undefined) return unavailable('宿主没有注册 skill 服务')
  const held = view
  try {
    const lister = held.skills as unknown as CatalogLister
    const options: { cwd?: string; scope?: object } = {
      ...(request.cwd === undefined ? {} : { cwd: request.cwd }),
      ...(held.scope === undefined ? {} : { scope: held.scope }),
    }

    const problems: { kind: string; message: string }[] = []
    let summaries: readonly SkillSummaryLike[]
    let complete = false
    if (typeof lister.observe === 'function') {
      try {
        const snapshot = await lister.observe(options)
        summaries = snapshot.skills
        complete = snapshot.complete
      } catch (error) {
        summaries = await lister.list(options)
        problems.push({ kind: 'observe-failed', message: describe(error) })
      }
    } else {
      summaries = await lister.list(options)
      problems.push({
        kind: 'no-observe',
        message: '宿主没有 observe()，无法判定发现是否完整',
      })
    }

    // 用户要求（2026-11-11）：步骤库只载入 bio 与 cadd 技能，其余不进入画布目录。
    const kept = summaries.filter(isBioOrCaddSkill)

    // 注册表已经按名字合并同名条目；这里只按真实路径再合一次（同一份 SKILL.md 多挂载）。
    const byPath = new Map<string, CatalogSkillItem>()
    const items: CatalogSkillItem[] = []
    for (const summary of kept) {
      const item = toItem(summary)
      if (item.path !== undefined) {
        const contract = await readSkillContract(item.path)
        if (contract.problem !== undefined) {
          problems.push({ kind: 'ports-unreadable', message: `${item.id}: ${contract.problem}` })
        }
        if (contract.digest12 !== undefined) {
          item.digest12 = contract.digest12
          item.sourceRef = {
            kind: 'skill',
            source: item.source,
            path: item.path,
            digest12: contract.digest12,
          }
        }
        if (contract.ports !== undefined) item.ports = contract.ports
        if (contract.capabilityProblem === undefined) {
          if (contract.runtime !== undefined) item.runtime = contract.runtime
          if (contract.entry !== undefined) item.entry = contract.entry
          if (contract.requirements !== undefined) item.requirements = contract.requirements
          if (contract.resources !== undefined) item.resources = contract.resources
          item.runnable = Boolean(item.runtime && item.entry)
        }
      }
      if (item.path !== undefined) {
        const seen = byPath.get(item.path)
        if (seen !== undefined) {
          // 同一份文件挂了两处：保留先到的，来源分组若不同则记进 problems，不静默吞。
          if (seen.bucket !== item.bucket) {
            problems.push({
              kind: 'path-mounted-twice',
              message: `${item.path} 同时来自 ${seen.source} 与 ${item.source}，按先到的那条展示`,
            })
          }
          continue
        }
        byPath.set(item.path, item)
      }
      items.push(item)
    }

    items.sort((a, b) => {
      const byBucket = BUCKETS.indexOf(a.bucket) - BUCKETS.indexOf(b.bucket)
      return byBucket !== 0 ? byBucket : a.name.localeCompare(b.name)
    })

    const buckets = BUCKETS.map((key) => ({
      key,
      count: items.filter((item) => item.bucket === key).length,
    })).filter((entry) => entry.count > 0)

    if (!complete && !problems.some((problem) => problem.kind === 'no-observe')) {
      problems.push({
        kind: 'incomplete',
        message: '技能发现未完成（provider 未全部返回或目录正在变），列表可能缺条目',
      })
    }

    return {
      available: true,
      total: items.length,
      raw: summaries.length,
      complete,
      items,
      buckets,
      problems,
    }
  } finally {
    await held.release?.()
  }
}

const PORT_NAME = /^[a-zA-Z0-9_.-]+$/

/** 读 SKILL.md 的端口声明、能力包契约与内容指纹；失败只报问题，不伪造数据。 */
export interface SkillContractResult {
  digest12?: string
  ports?: NodePorts
  portsProblem?: string
  runtime?: NodeRuntime
  entry?: string
  requirements?: string[]
  resources?: NodeResources
  capabilityProblem?: string
  problem?: string
}

const contractCache = new Map<string, { mtimeMs: number; size: number; result: SkillContractResult }>()

export async function readSkillContract(
  path: string,
): Promise<SkillContractResult> {
  const filePath = path.endsWith('.md') ? path : `${path.replace(/\/+$/, '')}/SKILL.md`
  try {
    const key = resolve(filePath).toLowerCase()
    const info = await stat(filePath)
    const hit = contractCache.get(key)
    if (hit !== undefined && hit.mtimeMs === info.mtimeMs && hit.size === info.size) {
      return hit.result
    }
    const bytes = await readFile(filePath)
    const digest12 = createHash('sha256').update(bytes).digest('hex').slice(0, 12)
    const text = bytes.toString('utf8')
    const parsed = parseSkillContract(text)
    const result = {
      digest12,
      ...parsed,
    }
    if (contractCache.size >= 1000) contractCache.clear()
    contractCache.set(key, { mtimeMs: info.mtimeMs, size: info.size, result })
    return result
  } catch (error) {
    return { problem: describe(error) }
  }
}

/**
 * 在同一处解析 frontmatter 的端口与能力包契约（runtime/entry/requirements/resources）。
 */
export function parseSkillContract(text: string): {
  ports?: NodePorts
  portsProblem?: string
  runtime?: NodeRuntime
  entry?: string
  requirements?: string[]
  resources?: NodeResources
  capabilityProblem?: string
} {
  const source = text.replace(/^\uFEFF/, '')
  const match = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!match) return {}

  let front: unknown
  try {
    front = parseYaml(match[1])
  } catch (error) {
    // 宽松降级：frontmatter 不是严格 YAML 时按纯提示词卡处理，不阻断目录、不刷告警。
    return {}
  }

  if (front === null || typeof front !== 'object' || Array.isArray(front)) return {}
  const record = front as Record<string, unknown>

  let ports: NodePorts | undefined
  let portsProblem: string | undefined
  try {
    ports = parsePortsFromRecord(record)
  } catch (error) {
    portsProblem = describe(error)
  }

  let capability: {
    runtime?: NodeRuntime
    entry?: string
    requirements?: string[]
    resources?: NodeResources
  } = {}
  let capabilityProblem: string | undefined
  try {
    capability = parseCapability(record)
  } catch (error) {
    capabilityProblem = describe(error)
  }

  return {
    ...(ports !== undefined ? { ports } : {}),
    ...(portsProblem !== undefined ? { portsProblem } : {}),
    ...capability,
    ...(capabilityProblem !== undefined ? { capabilityProblem } : {}),
  }
}

export function parsePorts(text: string): NodePorts | undefined {
  const contract = parseSkillContract(text)
  if (contract.portsProblem !== undefined) {
    throw new Error(contract.portsProblem)
  }
  return contract.ports
}

function parsePortsFromRecord(record: Record<string, unknown>): NodePorts | undefined {
  const inputs = portList(record.inputs, 'inputs')
  const outputs = portList(record.outputs, 'outputs')
  if (inputs === undefined && outputs === undefined) return undefined
  return {
    ...(inputs === undefined ? {} : { inputs }),
    ...(outputs === undefined ? {} : { outputs }),
  }
}

function parseCapability(record: Record<string, unknown>): {
  runtime?: NodeRuntime
  entry?: string
  requirements?: string[]
  resources?: NodeResources
} {
  let runtime: NodeRuntime | undefined
  if (record.runtime !== undefined && record.runtime !== null) {
    if (typeof record.runtime !== 'string') {
      throw new Error(`runtime 必须是字符串（当前：${typeof record.runtime}）`)
    }
    const trimmed = record.runtime.trim()
    if (!isNodeRuntime(trimmed)) {
      throw new Error(`runtime 必须是 python、node 或 shell（当前：${record.runtime}）`)
    }
    runtime = trimmed
  }

  let entry: string | undefined
  if (record.entry !== undefined && record.entry !== null) {
    if (typeof record.entry !== 'string') {
      throw new Error(`entry 必须是字符串（当前：${typeof record.entry}）`)
    }
    const trimmed = record.entry.trim()
    if (trimmed === '') {
      throw new Error('entry 不能为空串')
    }
    entry = trimmed
  }

  let requirements: string[] | undefined
  if (record.requirements !== undefined && record.requirements !== null) {
    if (!Array.isArray(record.requirements)) {
      throw new Error('requirements 必须是字符串列表')
    }
    const list: string[] = []
    for (const [index, item] of record.requirements.entries()) {
      if (typeof item !== 'string') {
        throw new Error(`requirements[${index}] 必须是字符串`)
      }
      const trimmed = item.trim()
      if (trimmed === '') {
        throw new Error(`requirements[${index}] 不能为空串`)
      }
      list.push(trimmed)
    }
    if (list.length > 0) requirements = list
  }

  let resources: NodeResources | undefined
  if (record.resources !== undefined && record.resources !== null) {
    if (typeof record.resources !== 'object' || Array.isArray(record.resources)) {
      throw new Error('resources 必须是映射')
    }
    const rawRes = record.resources as Record<string, unknown>
    let memory: string | undefined
    let cpu: number | undefined
    let timeout: number | undefined

    if (rawRes.memory !== undefined && rawRes.memory !== null) {
      if (typeof rawRes.memory !== 'string') {
        throw new Error('resources.memory 必须是字符串')
      }
      const trimmed = rawRes.memory.trim()
      if (trimmed === '') {
        throw new Error('resources.memory 不能为空串')
      }
      memory = trimmed
    }

    if (rawRes.cpu !== undefined && rawRes.cpu !== null) {
      if (typeof rawRes.cpu !== 'number' || !Number.isFinite(rawRes.cpu) || rawRes.cpu <= 0) {
        throw new Error('resources.cpu 必须是大于 0 的数字')
      }
      cpu = rawRes.cpu
    }

    if (rawRes.timeout !== undefined && rawRes.timeout !== null) {
      if (typeof rawRes.timeout !== 'number' || !Number.isFinite(rawRes.timeout) || rawRes.timeout <= 0) {
        throw new Error('resources.timeout 必须是大于 0 的数字')
      }
      timeout = rawRes.timeout
    }

    if (memory !== undefined || cpu !== undefined || timeout !== undefined) {
      resources = {
        ...(memory !== undefined ? { memory } : {}),
        ...(cpu !== undefined ? { cpu } : {}),
        ...(timeout !== undefined ? { timeout } : {}),
      }
    }
  }

  return {
    ...(runtime !== undefined ? { runtime } : {}),
    ...(entry !== undefined ? { entry } : {}),
    ...(requirements !== undefined ? { requirements } : {}),
    ...(resources !== undefined ? { resources } : {}),
  }
}

function portList(raw: unknown, direction: string): PortSpec[] | undefined {
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) throw new Error(`${direction} 必须是列表`)
  if (raw.length === 0) return undefined
  const ports: PortSpec[] = []
  const names = new Set<string>()
  for (const [index, entry] of raw.entries()) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`${direction}[${index}] 必须是映射`)
    }
    const item = entry as Record<string, unknown>
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    if (name === '' || !PORT_NAME.test(name)) throw new Error(`${direction}[${index}] 端口名非法`)
    if (names.has(name)) throw new Error(`${direction} 端口名重复：${name}`)
    names.add(name)
    const type = typeof item.type === 'string' ? item.type.trim() : ''
    if (type === '') throw new Error(`${direction}[${index}] 缺 type`)
    const required = item.required
    if (required !== undefined && typeof required !== 'boolean') {
      throw new Error(`${direction}[${index}] required 必须是布尔`)
    }
    const multiple = item.multiple
    if (multiple !== undefined && typeof multiple !== 'boolean') {
      throw new Error(`${direction}[${index}] multiple 必须是布尔`)
    }
    ports.push({
      name,
      type,
      ...(required === undefined ? {} : { required }),
      ...(multiple === undefined ? {} : { multiple }),
      ...(typeof item.description === 'string' && item.description.trim() !== ''
        ? { description: item.description.trim() }
        : {}),
    })
  }
  return ports.length > 0 ? ports : undefined
}

/** 只保留 bio / cadd 技能；其余技能不进入步骤库。 */
function isBioOrCaddSkill(skill: SkillSummaryLike): boolean {
  const name = (skill.name ?? '').toLowerCase()
  const source = (skill.source ?? '').toLowerCase()
  const path = (skill.path ?? '').toLowerCase().replace(/\\/g, '/')
  return (
    name.startsWith('bio-') ||
    name.startsWith('cadd-') ||
    name.includes('cadd') ||
    source === 'community-bio' ||
    source.includes('cadd') ||
    path.includes('/community-bio/') ||
    path.includes('/cadd/')
  )
}

function unavailable(reason: string): CatalogSkillsResponse {
  return {
    available: false,
    reason,
    total: 0,
    raw: 0,
    complete: false,
    items: [],
    buckets: [],
    problems: [{ kind: 'unavailable', message: reason }],
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

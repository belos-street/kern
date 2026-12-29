import type { ReasoningEffort } from '@kern/ai'

const DEFAULT_NON_LOCAL_MODEL = 'gpt-4o-mini'
const DEFAULT_NON_LOCAL_BASE_URL = 'https://api.openai.com/v1'
const DEFAULT_LOCAL_MODEL = 'qwen/qwen4-35b-a3b'
const DEFAULT_LOCAL_BASE_URL = 'http://127.0.0.1:1234/v1'
const REASONING_EFFORT_LEVELS: readonly string[] = ['off', 'low', 'medium', 'high', 'xhigh']

/** CLI 侧的模型 / baseUrl / apiKey 覆盖项（local 表示 --local 模式，只读 LOCAL_* 与 KERN_* 变量）。 */
export interface ConnectionOverrides {
  local: boolean
  model?: string
  baseUrl?: string
  apiKey?: string
  noApiKey: boolean
}

/** 连接解析可读到的环境变量子集（显式声明，避免直接依赖 process.env 全量类型）。 */
export interface ConnectionEnv {
  KERN_MODEL?: string
  DEFAULT_MODEL?: string
  KERN_BASE_URL?: string
  OPENAI_BASE_URL?: string
  KERN_API_KEY?: string
  OPENCODE_API_KEY?: string
  OPENAI_API_KEY?: string
  LOCAL_MODEL?: string
  LOCAL_BASE_URL?: string
}

/** 解析完成后的连接三元组。 */
export interface ConnectionConfig {
  modelId: string
  baseUrl: string
  apiKey: string
}

/**
 * 按「CLI 覆盖 > 专用环境变量 > 通用环境变量 > 内置默认」的优先级解析连接配置。
 * local 模式绝不读取 OPENAI_* / DEFAULT_MODEL 等云端变量，避免误连远端。
 */
export function resolveConnectionConfig(
  overrides: ConnectionOverrides,
  env: ConnectionEnv
): ConnectionConfig {
  if (overrides.local) {
    return {
      modelId: overrides.model ?? env.LOCAL_MODEL ?? DEFAULT_LOCAL_MODEL,
      baseUrl: overrides.baseUrl ?? env.LOCAL_BASE_URL ?? DEFAULT_LOCAL_BASE_URL,
      apiKey: overrides.noApiKey ? '' : (overrides.apiKey ?? env.KERN_API_KEY ?? '')
    }
  }
  return {
    modelId: overrides.model ?? env.KERN_MODEL ?? env.DEFAULT_MODEL ?? DEFAULT_NON_LOCAL_MODEL,
    baseUrl:
      overrides.baseUrl ?? env.KERN_BASE_URL ?? env.OPENAI_BASE_URL ?? DEFAULT_NON_LOCAL_BASE_URL,
    apiKey: overrides.noApiKey
      ? ''
      : (overrides.apiKey ?? env.KERN_API_KEY ?? env.OPENCODE_API_KEY ?? env.OPENAI_API_KEY ?? '')
  }
}

/** 严格（大小写敏感）校验 reasoning effort 档位，非法值直接抛错并带上来源说明。 */
export function parseReasoningEffort(raw: string, source: string): ReasoningEffort {
  const value = raw.trim()
  if (!REASONING_EFFORT_LEVELS.includes(value)) {
    throw new Error(
      `Invalid ${source} "${value}"; expected one of: ${REASONING_EFFORT_LEVELS.join(', ')}`
    )
  }
  return value as ReasoningEffort
}

/** 环境变量版档位解析：未设置或全空白视为未指定，返回 undefined 由调用方回退默认值。 */
export function parseReasoningEffortEnv(raw: string | undefined): ReasoningEffort | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  return parseReasoningEffort(raw, 'KERN_REASONING_EFFORT')
}

/** 读取一个「必须是 > 0 的有限数字」的字段，否则返回 undefined（不做取整，保留原值）。 */
function readPositiveNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  return undefined
}

/** 从 LM Studio `GET /api/v0/models` 的 JSON 响应里取出指定模型的实际上下文长度。 */
export function parseLmStudioContextWindow(payload: unknown, modelId: string): number | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const data = (payload as { data?: unknown }).data
  if (!Array.isArray(data)) return undefined

  for (const item of data) {
    if (typeof item !== 'object' || item === null) continue
    const entry = item as {
      id?: unknown
      loaded_context_length?: unknown
      max_context_length?: unknown
    }
    if (entry.id !== modelId) continue
    return (
      readPositiveNumber(entry.loaded_context_length) ??
      readPositiveNumber(entry.max_context_length)
    )
  }
  return undefined
}

/** 已知模型的上下文长度内置映射（数字取字面量，避免依赖运行时探测）。 */
const KNOWN_MODEL_CONTEXT_WINDOW: Record<string, number> = {
  'deepseek-flash': 1_048_576,
  'deepseek-v4.1-flash': 1_000_000
}

/** 查询内置已知模型表的上下文长度；未知或空 id 返回 undefined，由调用方继续探测或回退默认值。 */
export function resolveKnownModelContextWindow(modelId: string): number | undefined {
  if (modelId === '') return undefined
  return Object.hasOwn(KNOWN_MODEL_CONTEXT_WINDOW, modelId)
    ? KNOWN_MODEL_CONTEXT_WINDOW[modelId]
    : undefined
}

const LM_STUDIO_DETECT_TIMEOUT_MS = 500

function isLocalHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]'
  )
}

export type FetchLike = (input: URL | string, init?: RequestInit) => Promise<Response>

/**
 * 仅对 localhost 端点尝试读取 LM Studio 的 `/api/v0/models` 实际加载上下文；
 * 网络失败 / 非 LM Studio 端点 / 超时都按「未探测到」返回 undefined，由调用方回退默认值。
 */
export async function detectLocalModelContextWindow(
  baseUrl: string,
  modelId: string,
  fetchImpl: FetchLike = fetch
): Promise<number | undefined> {
  let endpoint: URL
  try {
    const base = new URL(baseUrl)
    if (!isLocalHost(base.hostname)) return undefined
    endpoint = new URL('/api/v0/models', base)
  } catch {
    return undefined
  }

  try {
    const response = await fetchImpl(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(LM_STUDIO_DETECT_TIMEOUT_MS)
    })
    if (!response.ok) return undefined
    const payload: unknown = await response.json()
    return parseLmStudioContextWindow(payload, modelId)
  } catch {
    return undefined
  }
}

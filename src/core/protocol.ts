// Kern v0.1 公共协议类型。
// 字段新增必须升版本；冻结面见 docs/design/01-总体架构设计.md §11。

/**
 * 跨 Provider 的 opaque 身份载体。
 * core 只透传，不解释字段含义；权限由 harness / ToolContextFactory 计算。
 */
export type Principal = Record<string, unknown>

/** 结构化日志接口；实现由 runtime 注入，日志自动携带 threadId / runId。 */
export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void
  info(message: string, meta?: Record<string, unknown>): void
  warn(message: string, meta?: Record<string, unknown>): void
  error(message: string, meta?: Record<string, unknown>): void
}

/** 插件命名空间视图；底层用 metadata['plugin:<name>'] 隔离，防止互相覆盖。 */
export interface MetadataScope {
  get<T>(key: string): T | undefined
  set(key: string, value: unknown): void
  delete(key: string): void
}

/**
 * token 用量。
 * 约定：事件里的 usage 是本轮增量；RunState.usage 是 thread 累计，
 * RunState.runUsage 是本次 run 累计。
 */
export interface Usage {
  inputTokens: number
  outputTokens: number
  cachedInputTokens?: number
  reasoningTokens?: number
}

/** 工具 / 消息内容块；v0.1 只有 text，image / diff 推迟到 v0.2。 */
export type ContentBlock = {
  type: 'text'
  text: string
}

/**
 * 工具结构化结果。
 * 业务失败用 ok=false + error 回传模型，不抛异常；
 * 只有工具管线自身故障才走 ToolPipelineError。
 */
export interface ToolResult {
  ok: boolean
  content: ContentBlock[]
  error?: {
    code: string
    message: string
  }
}

/** 模型请求的工具调用；input 已聚合完成，不是流式分片。 */
export type ToolCall = {
  id: string
  name: string
  input: unknown
}

/** 发给模型的工具描述；jsonSchema 是协议层唯一真源，Zod 只是作者侧糖。 */
export interface ToolSpec {
  name: string
  description: string
  jsonSchema: Record<string, unknown>
  tags?: string[]
}

/** 用户消息内容；v0.1 只支持 text。 */
export type UserContent = {
  type: 'text'
  text: string
}

/**
 * assistant 内容块。
 * tool-use 与 ToolMessage 通过 call.id / toolCallId 配对；
 * reasoning 的 providerData 由 Provider 原样带回，core 不解释。
 */
export type AssistantContent =
  | { type: 'text'; text: string }
  | { type: 'tool-use'; call: ToolCall }
  | { type: 'reasoning'; text: string; providerData?: unknown }

/** 四种消息；顺序与 tool_use / tool_result 配对由 loop 负责保证。 */
export type SystemMessage = {
  role: 'system'
  content: string
}

export type UserMessage = {
  role: 'user'
  content: UserContent[]
}

export type AssistantMessage = {
  role: 'assistant'
  content: AssistantContent[]
}

export type ToolMessage = {
  role: 'tool'
  toolCallId: string
  content: ContentBlock[]
}

export type Message = SystemMessage | UserMessage | AssistantMessage | ToolMessage

/**
 * 模型结束原因。
 * 'error' 不能当正常回答：必须按 ProviderError 处理；
 * 'length' 可能截断 tool-call 参数，不能直接执行半截调用。
 */
export type FinishReason = 'stop' | 'tool-calls' | 'length' | 'content-filter' | 'error'

/**
 * Provider 产出的流式 chunk。
 * tool-call 的分片聚合在 Provider 内完成，core 只消费完整 ToolCall；
 * tool-call-started 只携带已知的 id + name，参数尚未聚合。
 */
export type ModelChunk =
  | { type: 'text-delta'; delta: string }
  | { type: 'reasoning-delta'; delta: string }
  | { type: 'tool-call-started'; toolCallId: string; name: string }
  | { type: 'tool-call'; call: ToolCall }
  | { type: 'usage'; usage: Usage }
  | { type: 'done'; finishReason: FinishReason }

/** Provider 能力声明；v0.2 起用于压缩与路由，v0.1 可省略。 */
export interface ProviderCapabilities {
  contextWindow: number
  supportsTools: boolean
  supportsReasoning: boolean
  supportsVision: boolean
}

/** 单次模型调用请求；messages 是 transformInput 处理后的请求视图。 */
export interface ModelRequest {
  model: string
  messages: Message[]
  tools: ToolSpec[]
  temperature?: number
  maxTokens?: number
  signal?: AbortSignal
}

/**
 * 模型 Provider 插件接口。
 * stream 是唯一执行路径；没有 invoke。
 * 重试 / 降级 / 缓存发生在 wrapModelCall，不塞回 Provider。
 */
export interface ModelProvider {
  id: string
  capabilities?: ProviderCapabilities
  stream(req: ModelRequest): AsyncIterable<ModelChunk>
  countTokens?(messages: Message[]): Promise<number>
}

/** 工具实时输出增量；由 ctx.emitOutput 写入，loop 转成 tool-output-delta。 */
export type ToolOutputDelta = {
  stream: 'stdout' | 'stderr'
  delta: string
}

/** wrapToolCall 前置闸门的决策；deny 归一为 failResult，不 abort run。 */
export type ToolDecision = 'allow' | 'deny'

/**
 * 一轮模型调用的聚合结果；由 callModel 从 ModelChunk 流聚合而来。
 * usage 是本轮增量；text 是拼接后的完整文本。
 */
export type ModelResponse = {
  text: string
  toolCalls: ToolCall[]
  usage: Usage
  finishReason: FinishReason
}

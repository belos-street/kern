/**
 * 消息、工具与流式事件协议。
 * 对齐 PI 的 pi-ai 核心类型，极简版只保留文本 / 思考 / 工具调用三类内容块。
 */

export interface TextContent {
  type: 'text'
  text: string
}

export interface ThinkingContent {
  type: 'thinking'
  thinking: string
}

export interface ToolCall {
  type: 'toolCall'
  id: string
  name: string
  arguments: Record<string, unknown>
  /** 模型给出的参数不是合法 JSON 对象时记录原因，arguments 为空对象。 */
  argumentsError?: string
}

/**
 * 统一 Usage 语义：input 为非缓存输入 token，cacheRead / cacheWrite 单独计，
 * totalTokens = input + output + cacheRead + cacheWrite（对齐 Anthropic 语义）。
 */
export interface Usage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
}

export type StopReason = 'stop' | 'length' | 'toolUse' | 'error' | 'aborted'

export interface SystemMessage {
  role: 'system'
  content: string
  timestamp: number
}

export interface UserMessage {
  role: 'user'
  content: string | TextContent[]
  timestamp: number
}

export interface AssistantMessage {
  role: 'assistant'
  content: (TextContent | ThinkingContent | ToolCall)[]
  api: string
  provider: string
  model: string
  usage: Usage
  stopReason: StopReason
  errorMessage?: string
  timestamp: number
  /** 从请求开始到响应结束的毫秒数，由 AssistantMessageEventStream 填充。 */
  durationMs?: number
}

export interface ToolResultMessage {
  role: 'toolResult'
  toolCallId: string
  toolName: string
  content: TextContent[]
  details?: unknown
  isError: boolean
  timestamp: number
}

export type Message = SystemMessage | UserMessage | AssistantMessage | ToolResultMessage

/** 模型可调用的工具。parameters 是 JSON Schema（唯一真源）。 */
export interface Tool<TParameters extends object = object> {
  name: string
  description: string
  parameters: TParameters
}

/** 一次 LLM 请求的输入。 */
export interface Context {
  systemPrompt?: string
  messages: Message[]
  tools?: Tool[]
}

export interface Model {
  id: string
  name: string
  api: string
  provider: string
  baseUrl: string
  reasoning: boolean
  contextWindow: number
  maxTokens: number
}

export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high' | 'xhigh'

export interface StreamOptions {
  signal?: AbortSignal
  apiKey?: string
  maxTokens?: number
  temperature?: number
  reasoningEffort?: ReasoningEffort
}

/**
 * 归一化的流式协议：所有 Provider 都把自家 SSE 翻译成这一组事件。
 * 正常流以 start 开始、经过若干增量、以 done 结束；请求失败可直接以 error 结束。
 */
export type AssistantMessageEvent =
  | { type: 'start'; partial: AssistantMessage }
  | { type: 'text_start'; contentIndex: number; partial: AssistantMessage }
  | { type: 'text_delta'; contentIndex: number; delta: string; partial: AssistantMessage }
  | { type: 'text_end'; contentIndex: number; content: string; partial: AssistantMessage }
  | { type: 'thinking_start'; contentIndex: number; partial: AssistantMessage }
  | { type: 'thinking_delta'; contentIndex: number; delta: string; partial: AssistantMessage }
  | { type: 'thinking_end'; contentIndex: number; content: string; partial: AssistantMessage }
  | { type: 'toolcall_start'; contentIndex: number; partial: AssistantMessage }
  | { type: 'toolcall_delta'; contentIndex: number; delta: string; partial: AssistantMessage }
  | { type: 'toolcall_end'; contentIndex: number; toolCall: ToolCall; partial: AssistantMessage }
  | {
      type: 'done'
      reason: Extract<StopReason, 'stop' | 'length' | 'toolUse'>
      message: AssistantMessage
    }
  | { type: 'error'; reason: Extract<StopReason, 'aborted' | 'error'>; error: AssistantMessage }

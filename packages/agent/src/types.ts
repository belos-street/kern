/**
 * Agent 层的类型契约。
 * 对齐 PI 的 pi-agent-core：AgentMessage 是可扩展的对话消息，
 * AgentEvent 是唯一对外事件协议，工具执行与钩子都围绕它展开。
 */

import type {
  AssistantMessage,
  AssistantMessageEvent,
  AssistantMessageEventStream,
  Context,
  Message,
  Model,
  StreamOptions,
  TextContent,
  ToolResultMessage
} from '@kern/ai'

export type StreamFn = (
  model: Model,
  context: Context,
  options?: StreamOptions
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>

export type ToolExecutionMode = 'sequential' | 'parallel'

export type QueueMode = 'all' | 'one-at-a-time'

/** 助手消息里的工具调用内容块。 */
export type AgentToolCall = Extract<AssistantMessage['content'][number], { type: 'toolCall' }>

/** 应用可通过声明合并扩展自己的消息类型（例如 UI 通知）。 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface CustomAgentMessages {}

export type AgentMessage = Message | CustomAgentMessages[keyof CustomAgentMessages]

/** 工具执行结果：content 回填给模型，details 留给 UI / 日志。 */
export interface AgentToolResult<TDetails = unknown> {
  content: TextContent[]
  details: TDetails
  /** 不抛异常地报告失败，content 会作为错误结果回填。 */
  isError?: boolean
  /** 提示：本批工具全部 terminate 时，跳过下一轮自动模型调用。 */
  terminate?: boolean
}

export type AgentToolUpdateCallback<TDetails = unknown> = (
  partialResult: AgentToolResult<TDetails>
) => void

/** Agent 运行时能执行的工具；parameters 是 JSON Schema。 */
export interface AgentTool<TParams extends object = object, TDetails = unknown> {
  name: string
  label: string
  description: string
  parameters: Record<string, unknown>
  execute(
    toolCallId: string,
    params: TParams,
    signal?: AbortSignal,
    onUpdate?: AgentToolUpdateCallback<TDetails>
  ): Promise<AgentToolResult<TDetails>>
  /** 设为 sequential 时，整批工具调用退化为串行执行。 */
  executionMode?: ToolExecutionMode
}

export interface AgentContext {
  systemPrompt: string
  messages: AgentMessage[]
  tools: AgentTool[]
}

export interface BeforeToolCallContext {
  assistantMessage: AssistantMessage
  toolCall: AgentToolCall
  args: unknown
  context: AgentContext
}

export interface BeforeToolCallResult {
  /** 阻止执行，改为回填错误工具结果。 */
  block?: boolean
  reason?: string
  terminate?: boolean
}

export interface AfterToolCallContext {
  assistantMessage: AssistantMessage
  toolCall: AgentToolCall
  args: unknown
  result: AgentToolResult
  isError: boolean
  context: AgentContext
}

export interface AfterToolCallResult {
  content?: TextContent[]
  details?: unknown
  isError?: boolean
  terminate?: boolean
}

/** 单次 turn 结束后的工具调用结果。 */
export interface AgentToolCallOutcome {
  toolCall: AgentToolCall
  result: AgentToolResult
  isError: boolean
  durationMs?: number
}

/** 低层 Agent Loop 的配置：只保留几个可选回调，没有插件注册表。 */
export interface AgentLoopConfig {
  model: Model
  /** 每次请求前把 AgentMessage[] 转成模型认识的 Message[]。契约：不得抛出。 */
  convertToLlm: (messages: AgentMessage[]) => Message[] | Promise<Message[]>
  /** 可选：在 convertToLlm 之前裁剪 / 注入上下文。契约：不得抛出。 */
  transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>
  getApiKey?: (provider: string) => Promise<string | undefined> | string | undefined
  beforeToolCall?: (
    context: BeforeToolCallContext,
    signal?: AbortSignal
  ) => Promise<BeforeToolCallResult | undefined>
  afterToolCall?: (
    context: AfterToolCallContext,
    signal?: AbortSignal
  ) => Promise<AfterToolCallResult | undefined>
  toolExecution?: ToolExecutionMode
  /** 当前回合结束后注入的引导消息（用户可中途打断方向）。 */
  getSteeringMessages?: () => Promise<AgentMessage[]>
  /** Agent 本应停止时检查的后续消息。 */
  getFollowUpMessages?: () => Promise<AgentMessage[]>
}

/**
 * Agent 对外的生命周期事件。
 * turn = 一次助手响应 + 它发起的工具执行与结果。
 */
export type AgentEvent =
  | { type: 'agent_start' }
  | { type: 'agent_end'; messages: AgentMessage[] }
  | { type: 'turn_start' }
  | { type: 'turn_end'; message: AgentMessage; toolResults: ToolResultMessage[] }
  | { type: 'message_start'; message: AgentMessage }
  | { type: 'message_update'; message: AgentMessage; assistantMessageEvent: AssistantMessageEvent }
  | { type: 'message_end'; message: AgentMessage }
  | { type: 'tool_execution_start'; toolCallId: string; toolName: string; args: unknown }
  | {
      type: 'tool_execution_update'
      toolCallId: string
      toolName: string
      args: unknown
      partialResult: AgentToolResult
    }
  | {
      type: 'tool_execution_end'
      toolCallId: string
      toolName: string
      result: AgentToolResult
      isError: boolean
      durationMs?: number
    }

export type AgentEventSink = (event: AgentEvent) => Promise<void> | void

export interface AgentState {
  systemPrompt: string
  model: Model
  set tools(tools: AgentTool[])
  get tools(): AgentTool[]
  set messages(messages: AgentMessage[])
  get messages(): AgentMessage[]
  readonly isStreaming: boolean
  readonly streamingMessage?: AgentMessage
  readonly pendingToolCalls: ReadonlySet<string>
  readonly errorMessage?: string
}

export type AgentInitialState = Partial<
  Pick<AgentState, 'systemPrompt' | 'model' | 'tools' | 'messages'>
>

export interface AgentOptions {
  initialState?: AgentInitialState
  streamFn: StreamFn
  convertToLlm?: (messages: AgentMessage[]) => Message[] | Promise<Message[]>
  transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>
  getApiKey?: (provider: string) => Promise<string | undefined> | string | undefined
  beforeToolCall?: AgentLoopConfig['beforeToolCall']
  afterToolCall?: AgentLoopConfig['afterToolCall']
  toolExecution?: ToolExecutionMode
  steeringMode?: QueueMode
  followUpMode?: QueueMode
}

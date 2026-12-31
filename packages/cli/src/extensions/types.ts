import type { ToolResultMessage } from '@kern/ai'
import type { AgentMessage, AgentTool, AgentToolResult } from '@kern/agent'

export type BeforeToolHandlerResult =
  | { block?: boolean; reason?: string; terminate?: boolean }
  | undefined

export interface BeforeToolCallInput {
  toolCallId: string
  toolName: string
  args: unknown
}

export type BeforeToolHandler = (
  input: BeforeToolCallInput
) => Promise<BeforeToolHandlerResult> | BeforeToolHandlerResult

export interface AfterToolCallInput {
  toolCallId: string
  toolName: string
  args: unknown
  result: AgentToolResult
  isError: boolean
  durationMs?: number
}

export type AfterToolHandlerResult =
  | {
      content?: AgentToolResult['content']
      details?: unknown
      isError?: boolean
      terminate?: boolean
    }
  | undefined

export type AfterToolHandler = (
  input: AfterToolCallInput
) => Promise<AfterToolHandlerResult> | AfterToolHandlerResult

export type ContextHandler = (
  messages: AgentMessage[],
  signal?: AbortSignal
) => Promise<AgentMessage[]> | AgentMessage[]

export interface SessionStartEvent {
  sessionId: string
}

export interface TurnEndEvent {
  message: AgentMessage
  toolResults: ToolResultMessage[]
}

export interface AgentEndEvent {
  messages: AgentMessage[]
}

export type LifecycleHandler<TEvent> = (event: TEvent) => Promise<void> | void

export interface ExtensionEventMap {
  before_tool_call: BeforeToolHandler
  after_tool_call: AfterToolHandler
  context: ContextHandler
  session_start: LifecycleHandler<SessionStartEvent>
  turn_end: LifecycleHandler<TurnEndEvent>
  agent_end: LifecycleHandler<AgentEndEvent>
}

export type ExtensionEventName = keyof ExtensionEventMap

export interface ExtensionAPI {
  readonly cwd: string
  registerTool(tool: AgentTool): void
  onBeforeToolCall(handler: BeforeToolHandler): void
  on<K extends ExtensionEventName>(event: K, handler: ExtensionEventMap[K]): void
  setStatus(key: string, text: string | undefined): void
  appendEntry(customType: string, data: unknown): void
  appendSystemPrompt(text: string): void
  confirm(title: string, detail?: string): Promise<boolean>
}

export type ExtensionFactory = (api: ExtensionAPI) => void | Promise<void>

export interface ExtensionInput {
  name: string
  source?: string
  factory: ExtensionFactory
}

export interface LoadedExtensionInfo {
  name: string
  source: string
  toolNames: string[]
}

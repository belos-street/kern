/**
 * AgentSession：一个会话的完整 harness（agent + 持久化 + 工具 + system prompt）。
 * 对齐 PI 的 AgentSession 最小切片：监听 message_end 落盘，恢复时把历史回灌给 Agent。
 */

import type { AssistantMessage, Message, Model } from '@kern/ai'
import {
  Agent,
  type AgentEvent,
  type AgentMessage,
  type AgentOptions,
  type AgentTool,
  type StreamFn
} from '@kern/agent'
import { SessionManager } from './session-manager.ts'
import { buildSystemPrompt, loadContextFiles } from './system-prompt.ts'
import { createTools } from './tools/index.ts'

function isReplayableAssistant(message: AssistantMessage): boolean {
  if (message.stopReason === 'error' || message.stopReason === 'aborted') return false
  return message.content.some(
    (block) => block.type === 'toolCall' || (block.type === 'text' && block.text !== '')
  )
}

/** 过滤掉不可回放给模型的助手消息（error / aborted / 无文本且无工具调用）。 */
export function filterReplayableMessages(messages: AgentMessage[]): Message[] {
  const result: Message[] = []
  for (const message of messages) {
    if (message.role === 'assistant') {
      if (isReplayableAssistant(message)) result.push(message)
      continue
    }
    if (message.role === 'system' || message.role === 'user' || message.role === 'toolResult') {
      result.push(message)
    }
  }
  return result
}

export interface AgentSessionOptions {
  cwd: string
  model: Model
  streamFn: StreamFn
  tools?: AgentTool[]
  sessionManager?: SessionManager
  /** 覆盖自动构造的 system prompt（测试用）。 */
  systemPrompt?: string
  agentOptions?: Pick<
    AgentOptions,
    | 'convertToLlm'
    | 'transformContext'
    | 'beforeToolCall'
    | 'afterToolCall'
    | 'toolExecution'
    | 'steeringMode'
    | 'followUpMode'
  >
}

export class AgentSession {
  readonly agent: Agent
  sessionManager: SessionManager
  readonly cwd: string
  private unsubscribe: () => void

  constructor(options: AgentSessionOptions) {
    this.cwd = options.cwd
    this.sessionManager = options.sessionManager ?? SessionManager.create(options.cwd)
    const tools = options.tools ?? createTools(options.cwd)
    const systemPrompt =
      options.systemPrompt ??
      buildSystemPrompt({
        cwd: options.cwd,
        tools,
        contextFiles: loadContextFiles(options.cwd)
      })

    const { convertToLlm: customConvertToLlm, ...agentOptions } = options.agentOptions ?? {}
    const convertToLlm = (messages: AgentMessage[]): Message[] | Promise<Message[]> => {
      const replayable = filterReplayableMessages(messages)
      return customConvertToLlm ? customConvertToLlm(replayable) : replayable
    }
    this.agent = new Agent({
      initialState: {
        systemPrompt,
        model: options.model,
        tools,
        messages: this.sessionManager.buildMessages()
      },
      streamFn: options.streamFn,
      ...agentOptions,
      convertToLlm
    })

    this.unsubscribe = this.agent.subscribe((event) => {
      if (event.type === 'message_end') this.persistMessage(event.message)
    })
  }

  subscribe(
    listener: (event: AgentEvent, signal: AbortSignal) => Promise<void> | void
  ): () => void {
    return this.agent.subscribe(listener)
  }

  async prompt(input: string): Promise<void>
  async prompt(input: AgentMessage | AgentMessage[]): Promise<void>
  async prompt(input: string | AgentMessage | AgentMessage[]): Promise<void> {
    if (typeof input === 'string') {
      await this.agent.prompt(input)
      return
    }
    await this.agent.prompt(input)
  }

  abort(): void {
    this.agent.abort()
  }

  /** 开启新会话：清空内存上下文并切换到新的会话文件（旧会话文件保留）。 */
  startNewSession(): void {
    if (this.agent.state.isStreaming) {
      throw new Error(
        'Agent is already processing. Wait for completion before starting a new session.'
      )
    }
    this.sessionManager = this.sessionManager.createNewSession()
    this.agent.reset()
  }

  waitForIdle(): Promise<void> {
    return this.agent.waitForIdle()
  }

  get messages(): AgentMessage[] {
    return this.agent.state.messages
  }

  get model(): Model {
    return this.agent.state.model
  }

  dispose(): void {
    this.agent.abort()
    this.unsubscribe()
  }

  private persistMessage(message: AgentMessage): void {
    // 错误 / 中止的助手消息不写入历史，避免恢复时把失败响应回放给模型。
    if (
      message.role === 'assistant' &&
      (message.stopReason === 'error' || message.stopReason === 'aborted')
    ) {
      return
    }
    this.sessionManager.appendMessage(message)
  }
}

export function createAgentSession(options: AgentSessionOptions): AgentSession {
  return new AgentSession(options)
}

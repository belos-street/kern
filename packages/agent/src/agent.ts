/**
 * 有状态的 Agent：持有对话、模型、工具与队列，内部驱动 runAgentLoop。
 * 对齐 PI 的 Agent 类：订阅事件、prompt / continue / steer / followUp / abort / waitForIdle。
 */

import {
  emptyUsage,
  type AssistantMessage,
  type Message,
  type Model,
  type ToolResultMessage
} from '@kern/ai'
import { runAgentLoop, runAgentLoopContinue } from './agent-loop.ts'
import type {
  AgentContext,
  AgentEvent,
  AgentInitialState,
  AgentLoopConfig,
  AgentMessage,
  AgentOptions,
  AgentState,
  AgentTool,
  QueueMode,
  StreamFn
} from './types.ts'

const DEFAULT_MODEL: Model = {
  id: 'unknown',
  name: 'unknown',
  api: 'unknown',
  provider: 'unknown',
  baseUrl: '',
  reasoning: false,
  contextWindow: 0,
  maxTokens: 0
}

type MutableAgentState = Omit<
  AgentState,
  'isStreaming' | 'streamingMessage' | 'pendingToolCalls' | 'errorMessage'
> & {
  isStreaming: boolean
  streamingMessage?: AgentMessage
  pendingToolCalls: Set<string>
  errorMessage?: string
}

type AgentListener = (event: AgentEvent, signal: AbortSignal) => Promise<void> | void

function createMutableAgentState(initialState: AgentInitialState = {}): MutableAgentState {
  let tools = initialState.tools?.slice() ?? []
  let messages = initialState.messages?.slice() ?? []

  return {
    systemPrompt: initialState.systemPrompt ?? '',
    model: initialState.model ?? DEFAULT_MODEL,
    get tools() {
      return tools
    },
    set tools(nextTools: AgentTool[]) {
      tools = nextTools.slice()
    },
    get messages() {
      return messages
    },
    set messages(nextMessages: AgentMessage[]) {
      messages = nextMessages.slice()
    },
    isStreaming: false,
    streamingMessage: undefined,
    pendingToolCalls: new Set<string>(),
    errorMessage: undefined
  }
}

function defaultConvertToLlm(messages: AgentMessage[]): Message[] {
  return messages.filter((message): message is Message => {
    if (
      message.role === 'system' ||
      message.role === 'user' ||
      message.role === 'assistant' ||
      message.role === 'toolResult'
    ) {
      if (
        message.role === 'assistant' &&
        (message.stopReason === 'error' || message.stopReason === 'aborted')
      ) {
        return false
      }
      return true
    }
    return false
  })
}

class PendingMessageQueue {
  private messages: AgentMessage[] = []
  mode: QueueMode

  constructor(mode: QueueMode) {
    this.mode = mode
  }

  enqueue(message: AgentMessage): void {
    this.messages.push(message)
  }

  hasItems(): boolean {
    return this.messages.length > 0
  }

  peek(): AgentMessage[] {
    if (this.mode === 'all') return this.messages.slice()
    const first = this.messages[0]
    return first ? [first] : []
  }

  drain(): AgentMessage[] {
    const drained = this.peek()
    this.messages = this.messages.slice(drained.length)
    return drained
  }

  clear(): void {
    this.messages = []
  }
}

interface ActiveRun {
  promise: Promise<void>
  resolve: () => void
  abortController: AbortController
}

export class Agent {
  private _state: MutableAgentState
  private listeners = new Set<AgentListener>()
  private steeringQueue: PendingMessageQueue
  private followUpQueue: PendingMessageQueue
  private activeRun?: ActiveRun
  private currentRunMessages: AgentMessage[] = []
  private streamFunction: StreamFn
  private convertToLlm: NonNullable<AgentOptions['convertToLlm']>
  private transformContext: AgentOptions['transformContext']
  private getApiKey: AgentOptions['getApiKey']
  private beforeToolCall: AgentOptions['beforeToolCall']
  private afterToolCall: AgentOptions['afterToolCall']
  private toolExecution: NonNullable<AgentOptions['toolExecution']>

  constructor(options: AgentOptions) {
    this._state = createMutableAgentState(options.initialState)
    this.streamFunction = options.streamFn
    this.convertToLlm = options.convertToLlm ?? defaultConvertToLlm
    this.transformContext = options.transformContext
    this.getApiKey = options.getApiKey
    this.beforeToolCall = options.beforeToolCall
    this.afterToolCall = options.afterToolCall
    this.toolExecution = options.toolExecution ?? 'parallel'
    this.steeringQueue = new PendingMessageQueue(options.steeringMode ?? 'one-at-a-time')
    this.followUpQueue = new PendingMessageQueue(options.followUpMode ?? 'one-at-a-time')
  }

  subscribe(listener: AgentListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get state(): AgentState {
    return this._state
  }

  set steeringMode(mode: QueueMode) {
    this.steeringQueue.mode = mode
  }

  get steeringMode(): QueueMode {
    return this.steeringQueue.mode
  }

  set followUpMode(mode: QueueMode) {
    this.followUpQueue.mode = mode
  }

  get followUpMode(): QueueMode {
    return this.followUpQueue.mode
  }

  /** 排入引导消息：在当前助手回合（含工具调用）结束后、下一次请求前注入。 */
  steer(message: AgentMessage): void {
    this.steeringQueue.enqueue(message)
  }

  /** 排入后续消息：在 Agent 本应停止时才注入。 */
  followUp(message: AgentMessage): void {
    this.followUpQueue.enqueue(message)
  }

  clearSteeringQueue(): void {
    this.steeringQueue.clear()
  }

  clearFollowUpQueue(): void {
    this.followUpQueue.clear()
  }

  clearAllQueues(): void {
    this.clearSteeringQueue()
    this.clearFollowUpQueue()
  }

  hasQueuedMessages(): boolean {
    return this.steeringQueue.hasItems() || this.followUpQueue.hasItems()
  }

  peekQueuedMessages(): AgentMessage[] {
    const steering = this.steeringQueue.peek()
    return steering.length > 0 ? steering : this.followUpQueue.peek()
  }

  get signal(): AbortSignal | undefined {
    return this.activeRun?.abortController.signal
  }

  abort(): void {
    this.activeRun?.abortController.abort()
  }

  waitForIdle(): Promise<void> {
    return this.activeRun?.promise ?? Promise.resolve()
  }

  /** 清空对话与队列，保留 systemPrompt / model / tools。 */
  reset(): void {
    if (this.activeRun) {
      throw new Error('Agent is already processing. Wait for completion before resetting.')
    }
    this._state.messages = []
    this._state.isStreaming = false
    this._state.streamingMessage = undefined
    this._state.pendingToolCalls = new Set<string>()
    this._state.errorMessage = undefined
    this.clearFollowUpQueue()
    this.clearSteeringQueue()
  }

  async prompt(message: AgentMessage | AgentMessage[]): Promise<void>
  async prompt(input: string): Promise<void>
  async prompt(input: string | AgentMessage | AgentMessage[]): Promise<void> {
    if (this.activeRun) {
      throw new Error(
        'Agent is already processing a prompt. Use steer() or followUp() to queue messages, or wait for completion.'
      )
    }
    const messages = this.normalizePromptInput(input)
    await this.runPromptMessages(messages)
  }

  /** 从当前 transcript 继续；末尾消息必须是 user / toolResult。 */
  async continue(): Promise<void> {
    if (this.activeRun) {
      throw new Error('Agent is already processing. Wait for completion before continuing.')
    }
    if (this._state.messages.length === 0) {
      throw new Error('No messages to continue from')
    }

    const lastMessage = this._state.messages[this._state.messages.length - 1]!
    if (lastMessage.role === 'assistant') {
      const queuedSteering = this.steeringQueue.drain()
      if (queuedSteering.length > 0) {
        await this.runPromptMessages(queuedSteering, { skipInitialSteeringPoll: true })
        return
      }
      const queuedFollowUps = this.followUpQueue.drain()
      if (queuedFollowUps.length > 0) {
        await this.runPromptMessages(queuedFollowUps)
        return
      }
      throw new Error('Cannot continue from message role: assistant')
    }

    await this.runContinuation()
  }

  private normalizePromptInput(input: string | AgentMessage | AgentMessage[]): AgentMessage[] {
    if (Array.isArray(input)) return input
    if (typeof input !== 'string') return [input]
    return [{ role: 'user', content: [{ type: 'text', text: input }], timestamp: Date.now() }]
  }

  private async runPromptMessages(
    messages: AgentMessage[],
    options: { skipInitialSteeringPoll?: boolean } = {}
  ): Promise<void> {
    await this.runWithLifecycle(async (signal) => {
      await runAgentLoop(
        messages,
        this.createContextSnapshot(),
        this.createLoopConfig(options),
        (event) => this.processEvents(event),
        signal,
        this.streamFunction
      )
    })
  }

  private async runContinuation(): Promise<void> {
    await this.runWithLifecycle(async (signal) => {
      await runAgentLoopContinue(
        this.createContextSnapshot(),
        this.createLoopConfig(),
        (event) => this.processEvents(event),
        signal,
        this.streamFunction
      )
    })
  }

  private createContextSnapshot(): AgentContext {
    return {
      systemPrompt: this._state.systemPrompt,
      messages: this._state.messages.slice(),
      tools: this._state.tools.slice()
    }
  }

  private createLoopConfig(options: { skipInitialSteeringPoll?: boolean } = {}): AgentLoopConfig {
    let skipInitialSteeringPoll = options.skipInitialSteeringPoll === true
    return {
      model: this._state.model,
      convertToLlm: this.convertToLlm,
      transformContext: this.transformContext,
      getApiKey: this.getApiKey,
      beforeToolCall: this.beforeToolCall,
      afterToolCall: this.afterToolCall,
      toolExecution: this.toolExecution,
      getSteeringMessages: async () => {
        if (skipInitialSteeringPoll) {
          skipInitialSteeringPoll = false
          return []
        }
        return this.steeringQueue.drain()
      },
      getFollowUpMessages: async () => this.followUpQueue.drain()
    }
  }

  private async runWithLifecycle(executor: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (this.activeRun) {
      throw new Error('Agent is already processing.')
    }

    const abortController = new AbortController()
    let resolvePromise = () => {}
    const promise = new Promise<void>((resolve) => {
      resolvePromise = resolve
    })
    this.activeRun = { promise, resolve: resolvePromise, abortController }
    this.currentRunMessages = []

    this._state.isStreaming = true
    this._state.streamingMessage = undefined
    this._state.errorMessage = undefined

    try {
      await executor(abortController.signal)
    } catch (error) {
      await this.handleRunFailure(error, abortController.signal.aborted)
    } finally {
      this.finishRun()
    }
  }

  private async processSafely(event: AgentEvent): Promise<void> {
    try {
      await this.processEvents(event)
    } catch {
      // 失败补偿阶段优先保证状态与生命周期事件完整，单个监听器异常不再中断收尾。
    }
  }

  private async repairPendingToolResults(): Promise<ToolResultMessage[]> {
    let lastAssistantIndex = -1
    for (let index = this._state.messages.length - 1; index >= 0; index -= 1) {
      const message = this._state.messages[index]
      if (
        message &&
        message.role === 'assistant' &&
        message.content.some((block) => block.type === 'toolCall')
      ) {
        lastAssistantIndex = index
        break
      }
    }
    if (lastAssistantIndex === -1) return []
    const assistant = this._state.messages[lastAssistantIndex]
    if (!assistant || assistant.role !== 'assistant') return []
    const toolCalls = assistant.content.filter((block) => block.type === 'toolCall')
    const existingIds = new Set<string>()
    for (let index = lastAssistantIndex + 1; index < this._state.messages.length; index += 1) {
      const message = this._state.messages[index]
      if (message?.role === 'toolResult') existingIds.add(message.toolCallId)
    }
    const repaired: ToolResultMessage[] = []
    for (const call of toolCalls) {
      if (existingIds.has(call.id)) continue
      const synthetic: ToolResultMessage = {
        role: 'toolResult',
        toolCallId: call.id,
        toolName: call.name,
        content: [
          {
            type: 'text',
            text: 'Tool execution was interrupted before a result was recorded.'
          }
        ],
        details: undefined,
        isError: true,
        timestamp: Date.now()
      }
      await this.processSafely({ type: 'message_start', message: synthetic })
      await this.processSafely({ type: 'message_end', message: synthetic })
      await this.processSafely({
        type: 'tool_execution_end',
        toolCallId: call.id,
        toolName: call.name,
        result: { content: synthetic.content, details: undefined, isError: true },
        isError: true,
        durationMs: 0
      })
      repaired.push(synthetic)
    }
    return repaired
  }

  private async handleRunFailure(error: unknown, aborted: boolean): Promise<void> {
    const repaired = await this.repairPendingToolResults()
    const failureMessage: AssistantMessage = {
      role: 'assistant',
      content: [{ type: 'text', text: '' }],
      api: this._state.model.api,
      provider: this._state.model.provider,
      model: this._state.model.id,
      usage: emptyUsage(),
      stopReason: aborted ? 'aborted' : 'error',
      errorMessage: error instanceof Error ? error.message : String(error),
      timestamp: Date.now()
    }
    await this.processSafely({ type: 'message_start', message: failureMessage })
    await this.processSafely({ type: 'message_end', message: failureMessage })
    await this.processSafely({ type: 'turn_end', message: failureMessage, toolResults: repaired })
    await this.processSafely({ type: 'agent_end', messages: [...this.currentRunMessages] })
  }

  private finishRun(): void {
    this._state.isStreaming = false
    this._state.streamingMessage = undefined
    this._state.pendingToolCalls = new Set<string>()
    this.activeRun?.resolve()
    this.activeRun = undefined
  }

  /** 先把事件归约进内部状态，再按订阅顺序 await 监听器。 */
  private async processEvents(event: AgentEvent): Promise<void> {
    switch (event.type) {
      case 'message_start':
        this._state.streamingMessage = event.message
        break

      case 'message_update':
        this._state.streamingMessage = event.message
        break

      case 'message_end':
        this._state.streamingMessage = undefined
        this._state.messages.push(event.message)
        this.currentRunMessages.push(event.message)
        break

      case 'tool_execution_start': {
        const pendingToolCalls = new Set(this._state.pendingToolCalls)
        pendingToolCalls.add(event.toolCallId)
        this._state.pendingToolCalls = pendingToolCalls
        break
      }

      case 'tool_execution_end': {
        const pendingToolCalls = new Set(this._state.pendingToolCalls)
        pendingToolCalls.delete(event.toolCallId)
        this._state.pendingToolCalls = pendingToolCalls
        break
      }

      case 'turn_end':
        if (event.message.role === 'assistant' && event.message.errorMessage) {
          this._state.errorMessage = event.message.errorMessage
        }
        break

      case 'agent_end':
        this._state.streamingMessage = undefined
        break
    }

    const signal = this.activeRun?.abortController.signal
    if (!signal) {
      throw new Error('Agent listener invoked outside active run')
    }
    for (const listener of this.listeners) {
      await listener(event, signal)
    }
  }
}

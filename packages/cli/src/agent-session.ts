/**
 * AgentSession：一个会话的完整 harness（agent + 持久化 + 工具 + system prompt）。
 * 对齐 PI 的 AgentSession 最小切片：监听 message_end 落盘，恢复时把历史回灌给 Agent。
 */

import type { AssistantMessage, Context, Message, Model, TextContent } from '@kern/ai'
import {
  Agent,
  type AgentEvent,
  type AgentMessage,
  type AgentOptions,
  type AgentTool,
  type StreamFn
} from '@kern/agent'
import {
  buildSummaryRequestText,
  computeSummaryInputBudget,
  estimateMessageTokens,
  estimateMessagesTokens,
  renderTranscriptForSummary,
  SUMMARIZE_SYSTEM_PROMPT,
  SUMMARY_MAX_TOKENS
} from './compaction.ts'
import { SessionManager, type SessionEntry } from './session-manager.ts'
import { buildSystemPrompt, loadContextFiles } from './system-prompt.ts'
import { createTools } from './tools/index.ts'

export interface CompactionResult {
  summary: string
  firstKeptEntryId: string | null
  tokensBefore: number
}

export interface CompactOptions {
  signal?: AbortSignal
  timeoutMs?: number
}

const DEFAULT_COMPACTION_TIMEOUT_MS = 120_000

function waitForSummaryResponse(
  resultPromise: Promise<AssistantMessage>,
  signal: AbortSignal,
  timeoutMs: number,
  onTimeout: () => void
): Promise<AssistantMessage> {
  return new Promise((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    function settle(fn: () => void): void {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      signal.removeEventListener('abort', handleAbort)
      fn()
    }
    function handleAbort(): void {
      settle(() => reject(new Error('Compaction aborted')))
    }
    if (signal.aborted) {
      handleAbort()
      return
    }
    signal.addEventListener('abort', handleAbort, { once: true })
    timer = setTimeout(() => {
      settle(() => reject(new Error('Compaction summary timed out')))
      onTimeout()
    }, timeoutMs)
    resultPromise.then(
      (value) => settle(() => resolve(value)),
      (error: unknown) =>
        settle(() => reject(error instanceof Error ? error : new Error(String(error))))
    )
  })
}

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
  /** 最近一次自动压缩失败的错误信息（不影响正常对话）。 */
  lastCompactionError: string | undefined
  private readonly streamFn: StreamFn
  private compacting = false
  private compactAbortController?: AbortController
  private unsubscribe: () => void

  constructor(options: AgentSessionOptions) {
    this.cwd = options.cwd
    this.streamFn = options.streamFn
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

  get isCompacting(): boolean {
    return this.compacting
  }

  async prompt(input: string): Promise<void>
  async prompt(input: AgentMessage | AgentMessage[]): Promise<void>
  async prompt(input: string | AgentMessage | AgentMessage[]): Promise<void> {
    if (this.compacting) {
      throw new Error('Agent is currently compacting. Wait for completion.')
    }
    this.lastCompactionError = undefined
    if (!this.agent.state.isStreaming && this.shouldAutoCompact()) {
      try {
        await this.compact()
      } catch (error) {
        this.lastCompactionError = error instanceof Error ? error.message : String(error)
      }
    }
    if (typeof input === 'string') {
      await this.agent.prompt(input)
      return
    }
    await this.agent.prompt(input)
  }

  /** 空闲时压缩当前分支上下文；失败/中止/超时不修改任何会话状态。 */
  async compact(options: CompactOptions = {}): Promise<CompactionResult> {
    if (this.agent.state.isStreaming) {
      throw new Error('Cannot compact while agent is running')
    }
    if (this.compacting) throw new Error('Compaction is already in progress')
    const manager = this.sessionManager
    const leafId = manager.getLeafId()
    const branch = manager.getBranch()
    const firstKeptEntryId = this.chooseCompactionBoundary(branch)
    let toSummarize: AgentMessage[]
    if (firstKeptEntryId === null) {
      toSummarize = manager.buildMessages()
    } else {
      const boundaryEntry = manager.getEntry(firstKeptEntryId)
      if (!boundaryEntry || boundaryEntry.type !== 'message') {
        throw new Error(`Invalid compaction boundary entry: ${firstKeptEntryId}`)
      }
      if (boundaryEntry.parentId === null) throw new Error('No messages to compact')
      toSummarize = manager.buildMessages(boundaryEntry.parentId)
    }
    if (toSummarize.length === 0) throw new Error('No messages to compact')

    const transcript = renderTranscriptForSummary(
      toSummarize,
      computeSummaryInputBudget(this.model.contextWindow)
    )
    if (transcript.trim() === '') throw new Error('No messages to compact')

    const request: Context = {
      systemPrompt: SUMMARIZE_SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: buildSummaryRequestText(transcript) }],
          timestamp: Date.now()
        }
      ]
    }
    const tokensBefore = estimateMessagesTokens(manager.buildMessages())
    const controller = new AbortController()
    const externalSignal = options.signal
    const onExternalAbort = (): void => controller.abort()
    if (externalSignal) {
      if (externalSignal.aborted) controller.abort()
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
    this.compacting = true
    this.compactAbortController = controller
    try {
      const stream = await this.streamFn(this.model, request, {
        signal: controller.signal,
        maxTokens: SUMMARY_MAX_TOKENS,
        // 摘要请求显式关闭思考，避免把 2048 token 预算耗在 reasoning 上
        reasoningEffort: 'off'
      })
      const response = await waitForSummaryResponse(
        stream.result(),
        controller.signal,
        options.timeoutMs ?? DEFAULT_COMPACTION_TIMEOUT_MS,
        () => controller.abort()
      )
      if (response.stopReason === 'error' || response.stopReason === 'aborted') {
        throw new Error(
          response.errorMessage ??
            (response.stopReason === 'aborted' ? 'Compaction aborted' : 'Compaction summary failed')
        )
      }
      if (response.stopReason === 'length') {
        throw new Error('Compaction summary hit the maxTokens limit')
      }
      const summary = response.content
        .filter((block): block is TextContent => block.type === 'text')
        .map((block) => block.text)
        .join('\n')
        .trim()
      if (summary === '') throw new Error('Compaction summary was empty')
      if (
        this.sessionManager !== manager ||
        manager.getLeafId() !== leafId ||
        this.agent.state.isStreaming
      ) {
        throw new Error('Session state changed during compaction')
      }
      manager.appendCompaction(summary, firstKeptEntryId, tokensBefore)
      this.reloadContextFromSession()
      return { summary, firstKeptEntryId, tokensBefore }
    } finally {
      externalSignal?.removeEventListener('abort', onExternalAbort)
      if (this.compactAbortController === controller) this.compactAbortController = undefined
      this.compacting = false
    }
  }

  /** 空闲时用 sessionManager.buildMessages() 重建 Agent 上下文。 */
  reloadContextFromSession(): void {
    if (this.agent.state.isStreaming) {
      throw new Error('Cannot reload context while agent is running')
    }
    this.agent.state.messages = this.sessionManager.buildMessages()
  }

  /** 切到历史节点（同一会话文件内长出分支），并重建上下文。 */
  branchTo(entryId: string): void {
    if (this.agent.state.isStreaming) {
      throw new Error('Cannot switch branch while agent is running')
    }
    if (this.compacting) throw new Error('Cannot switch branch while compacting')
    const messages = this.sessionManager.buildMessages(entryId)
    this.sessionManager.setLeaf(entryId)
    this.agent.state.messages = messages
  }

  /** 复制当前分支到新会话文件并切换过去，返回新的 SessionManager。 */
  forkSession(): SessionManager {
    if (this.agent.state.isStreaming) {
      throw new Error('Cannot fork while agent is running')
    }
    if (this.compacting) throw new Error('Cannot fork while compacting')
    this.sessionManager = this.sessionManager.fork()
    this.reloadContextFromSession()
    return this.sessionManager
  }

  abort(): void {
    this.compactAbortController?.abort()
    this.agent.abort()
  }

  /** 开启新会话：清空内存上下文并切换到新的会话文件（旧会话文件保留）。 */
  startNewSession(): void {
    if (this.agent.state.isStreaming) {
      throw new Error(
        'Agent is already processing. Wait for completion before starting a new session.'
      )
    }
    if (this.compacting) throw new Error('Cannot start a new session while compacting')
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
    this.abort()
    this.unsubscribe()
  }

  private shouldAutoCompact(): boolean {
    const contextWindow = this.model.contextWindow
    if (!(contextWindow > 0)) return false
    const branch = this.sessionManager.getBranch()
    let lastCompactionIndex = -1
    for (let i = 0; i < branch.length; i++) {
      if (branch[i]?.type === 'compaction') lastCompactionIndex = i
    }
    const threshold = contextWindow * 0.75
    for (let i = branch.length - 1; i > lastCompactionIndex; i--) {
      const entry = branch[i]
      if (entry?.type !== 'message' || entry.message.role !== 'assistant') continue
      const message = entry.message
      if (message.stopReason === 'error' || message.stopReason === 'aborted') continue
      const used = message.usage.input + message.usage.cacheRead + message.usage.cacheWrite
      if (used <= threshold) return false
      // 如果系统提示词/工具定义等固定开销本身已超过阈值，压缩消息也无法降下来，跳过自动压缩
      const contentTokens = estimateMessagesTokens(this.sessionManager.buildMessages())
      return used - contentTokens <= threshold
    }
    return false
  }

  /**
   * 选择压缩后的保留边界：从最新消息往前按 token 估算累积保留预算，
   * 边界回退到安全消息（user / assistant），且不跨过上一次 compaction。
   */
  private chooseCompactionBoundary(branch: SessionEntry[]): string | null {
    let previousCompactionIndex = -1
    for (let i = 0; i < branch.length; i++) {
      if (branch[i]?.type === 'compaction') previousCompactionIndex = i
    }
    const messageIndexes: number[] = []
    for (let i = previousCompactionIndex + 1; i < branch.length; i++) {
      if (branch[i]?.type === 'message') messageIndexes.push(i)
    }
    if (messageIndexes.length === 0) throw new Error('No messages to compact')

    const contextWindow = this.model.contextWindow
    const keepBudget =
      contextWindow > 0 ? Math.min(8000, Math.max(500, Math.floor(contextWindow * 0.25))) : 8000
    let keptTokens = 0
    let boundaryIndex: number | null = null
    for (let k = messageIndexes.length - 1; k >= 0; k--) {
      const index = messageIndexes[k]!
      const entry = branch[index]
      if (!entry || entry.type !== 'message') continue
      const tokens = estimateMessageTokens(entry.message)
      if (boundaryIndex !== null && keptTokens + tokens > keepBudget) break
      keptTokens += tokens
      boundaryIndex = index
    }

    let safeIndex = boundaryIndex ?? messageIndexes[messageIndexes.length - 1]!
    while (safeIndex > previousCompactionIndex + 1) {
      const entry = branch[safeIndex]
      if (
        entry &&
        entry.type === 'message' &&
        (entry.message.role === 'user' || entry.message.role === 'assistant')
      ) {
        break
      }
      safeIndex -= 1
    }
    const safeEntry = branch[safeIndex]
    const isSafeBoundary =
      safeEntry !== undefined &&
      safeEntry.type === 'message' &&
      (safeEntry.message.role === 'user' || safeEntry.message.role === 'assistant')

    let hasEarlierContent = previousCompactionIndex >= 0
    for (const index of messageIndexes) {
      if (index < safeIndex) {
        hasEarlierContent = true
        break
      }
    }
    if (!isSafeBoundary || !hasEarlierContent) return null
    return safeEntry.id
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

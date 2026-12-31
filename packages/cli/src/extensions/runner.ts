import type { AgentMessage, AgentTool } from '@kern/agent'
import type {
  AfterToolCallInput,
  AfterToolHandler,
  AfterToolHandlerResult,
  AgentEndEvent,
  BeforeToolHandler,
  ContextHandler,
  ExtensionAPI,
  ExtensionEventMap,
  ExtensionEventName,
  ExtensionInput,
  LifecycleHandler,
  LoadedExtensionInfo,
  SessionStartEvent,
  TurnEndEvent
} from './types.ts'

export * from './types.ts'

export interface ExtensionRunnerOptions {
  onChange?: (runner: ExtensionRunner) => void
  cwd?: string
  onAppendEntry?: (customType: string, data: unknown) => void
  confirm?: (title: string, detail?: string) => Promise<boolean> | boolean
}

const DEFAULT_BLOCK_REASON = '被扩展拦截'

interface LoadedExtension {
  name: string
  source: string
  tools: AgentTool[]
}

function reportHandlerError(eventName: string, error: unknown): void {
  process.stderr.write(
    `Warning: 扩展 ${eventName} 处理器异常: ${error instanceof Error ? error.message : String(error)}\n`
  )
}

/**
 * 扩展加载器：串行执行每个扩展 factory，聚合工具 / 事件 hooks / 状态栏文本 / 追加 prompt。
 * 所有扩展共享同一份 statuses Map，任意写入都会触发 onChange 通知。
 */
export class ExtensionRunner {
  readonly #onChange?: (runner: ExtensionRunner) => void
  readonly #cwd: string
  readonly #extensions: LoadedExtension[] = []
  readonly #tools: AgentTool[] = []
  readonly #toolNames = new Set<string>()
  readonly #beforeHandlers: BeforeToolHandler[] = []
  readonly #afterHandlers: AfterToolHandler[] = []
  readonly #contextHandlers: ContextHandler[] = []
  readonly #sessionStartHandlers: Array<LifecycleHandler<SessionStartEvent>> = []
  readonly #turnEndHandlers: Array<LifecycleHandler<TurnEndEvent>> = []
  readonly #agentEndHandlers: Array<LifecycleHandler<AgentEndEvent>> = []
  readonly #statuses = new Map<string, string>()
  readonly #appendedSystemPrompts: string[] = []
  #onAppendEntry?: (customType: string, data: unknown) => void
  #confirmHandler?: (title: string, detail?: string) => Promise<boolean> | boolean

  constructor(options?: ExtensionRunnerOptions) {
    this.#onChange = options?.onChange
    this.#cwd = options?.cwd ?? process.cwd()
    this.#onAppendEntry = options?.onAppendEntry
    this.#confirmHandler = options?.confirm
  }

  setAppendEntryHandler(handler: ((customType: string, data: unknown) => void) | undefined): void {
    this.#onAppendEntry = handler
  }

  setConfirmHandler(
    handler: ((title: string, detail?: string) => Promise<boolean> | boolean) | undefined
  ): void {
    this.#confirmHandler = handler
  }

  async load(extensions: ExtensionInput[]): Promise<void> {
    for (const ext of extensions) {
      const loaded: LoadedExtension = { name: ext.name, source: ext.source ?? 'inline', tools: [] }
      const on: ExtensionAPI['on'] = (
        event: ExtensionEventName,
        handler: ExtensionEventMap[ExtensionEventName]
      ): void => {
        switch (event) {
          case 'before_tool_call':
            this.#beforeHandlers.push(handler as BeforeToolHandler)
            break
          case 'after_tool_call':
            this.#afterHandlers.push(handler as AfterToolHandler)
            break
          case 'context':
            this.#contextHandlers.push(handler as ContextHandler)
            break
          case 'session_start':
            this.#sessionStartHandlers.push(handler as LifecycleHandler<SessionStartEvent>)
            break
          case 'turn_end':
            this.#turnEndHandlers.push(handler as LifecycleHandler<TurnEndEvent>)
            break
          case 'agent_end':
            this.#agentEndHandlers.push(handler as LifecycleHandler<AgentEndEvent>)
            break
        }
      }
      const api: ExtensionAPI = {
        cwd: this.#cwd,
        registerTool: (tool: AgentTool) => {
          if (this.#toolNames.has(tool.name)) {
            throw new Error(`重复的扩展工具名称: ${tool.name}`)
          }
          this.#toolNames.add(tool.name)
          loaded.tools.push(tool)
          this.#tools.push(tool)
        },
        onBeforeToolCall: (handler: BeforeToolHandler) => {
          this.#beforeHandlers.push(handler)
        },
        on,
        setStatus: (key: string, text: string | undefined) => {
          if (text === undefined) this.#statuses.delete(key)
          else this.#statuses.set(key, text)
          this.#onChange?.(this)
        },
        appendEntry: (customType: string, data: unknown) => {
          if (customType.trim() === '') throw new Error('customType must not be empty')
          if (this.#onAppendEntry) this.#onAppendEntry(customType, data)
          else {
            process.stderr.write('Warning: 当前没有可用会话，appendEntry 已忽略\n')
          }
        },
        appendSystemPrompt: (text: string) => {
          const trimmed = text.trim()
          if (trimmed !== '') this.#appendedSystemPrompts.push(trimmed)
        },
        confirm: async (title: string, detail?: string): Promise<boolean> => {
          if (!this.#confirmHandler) {
            process.stderr.write(`Warning: 非交互模式不支持 confirm 弹窗，已自动拒绝: ${title}\n`)
            return false
          }
          try {
            return await this.#confirmHandler(title, detail)
          } catch (error) {
            reportHandlerError('confirm', error)
            return false
          }
        }
      }
      await ext.factory(api)
      this.#extensions.push(loaded)
    }
  }

  getLoadedExtensions(): LoadedExtensionInfo[] {
    return this.#extensions.map((ext) => ({
      name: ext.name,
      source: ext.source,
      toolNames: ext.tools.map((tool) => tool.name)
    }))
  }

  getStatuses(): Array<{ key: string; text: string }> {
    return [...this.#statuses.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, text]) => ({ key, text }))
  }

  getTools(): AgentTool[] {
    return [...this.#tools]
  }

  getAppendedSystemPrompt(): string[] {
    return [...this.#appendedSystemPrompts]
  }

  hasAfterToolHandlers(): boolean {
    return this.#afterHandlers.length > 0
  }

  hasContextHandlers(): boolean {
    return this.#contextHandlers.length > 0
  }

  /** 按注册顺序执行 before handler，首个 block 即短路返回；单个 handler 异常只告警并继续。 */
  async runBeforeToolCall(input: {
    toolCallId: string
    toolName: string
    args: unknown
  }): Promise<{ block: true; reason: string; terminate?: boolean } | undefined> {
    for (const handler of this.#beforeHandlers) {
      let result
      try {
        result = await handler(input)
      } catch (error) {
        reportHandlerError('before_tool_call', error)
        continue
      }
      if (result?.block === true) {
        const blocked: { block: true; reason: string; terminate?: boolean } = {
          block: true,
          reason: result.reason ?? DEFAULT_BLOCK_REASON
        }
        if (result.terminate === true) blocked.terminate = true
        return blocked
      }
    }
    return undefined
  }

  /** 顺序叠加 after handler 的覆盖结果；单个 handler 异常只告警并继续。 */
  async runAfterToolCall(input: AfterToolCallInput): Promise<AfterToolHandlerResult> {
    let currentResult = input.result
    let currentIsError = input.isError
    const override: NonNullable<AfterToolHandlerResult> = {}
    let hasOverride = false
    for (const handler of this.#afterHandlers) {
      let result
      try {
        result = await handler({
          ...input,
          result: currentResult,
          isError: currentIsError
        })
      } catch (error) {
        reportHandlerError('after_tool_call', error)
        continue
      }
      if (!result) continue
      if (result.content !== undefined) {
        override.content = result.content
        currentResult = { ...currentResult, content: result.content }
        hasOverride = true
      }
      if (result.details !== undefined) {
        override.details = result.details
        currentResult = { ...currentResult, details: result.details }
        hasOverride = true
      }
      if (result.isError !== undefined) {
        override.isError = result.isError
        currentIsError = result.isError
        hasOverride = true
      }
      if (result.terminate !== undefined) {
        override.terminate = result.terminate
        hasOverride = true
      }
    }
    return hasOverride ? override : undefined
  }

  /** 按注册顺序变换消息上下文；handler 收到数组副本，异常时保留当前结果并继续。 */
  async runContext(messages: AgentMessage[], signal?: AbortSignal): Promise<AgentMessage[]> {
    let current = [...messages]
    for (const handler of this.#contextHandlers) {
      try {
        const next = await handler([...current], signal)
        if (Array.isArray(next)) current = [...next]
      } catch (error) {
        reportHandlerError('context', error)
      }
    }
    return current
  }

  async emitSessionStart(event: SessionStartEvent): Promise<void> {
    for (const handler of this.#sessionStartHandlers) {
      try {
        await handler(event)
      } catch (error) {
        reportHandlerError('session_start', error)
      }
    }
  }

  async emitTurnEnd(event: TurnEndEvent): Promise<void> {
    for (const handler of this.#turnEndHandlers) {
      try {
        await handler(event)
      } catch (error) {
        reportHandlerError('turn_end', error)
      }
    }
  }

  async emitAgentEnd(event: AgentEndEvent): Promise<void> {
    for (const handler of this.#agentEndHandlers) {
      try {
        await handler(event)
      } catch (error) {
        reportHandlerError('agent_end', error)
      }
    }
  }
}

import type { AgentTool } from '@kern/agent'

export type BeforeToolHandlerResult =
  | { block?: boolean; reason?: string; terminate?: boolean }
  | undefined

export type BeforeToolHandler = (input: {
  toolCallId: string
  toolName: string
  args: unknown
}) => Promise<BeforeToolHandlerResult> | BeforeToolHandlerResult

export interface ExtensionAPI {
  registerTool(tool: AgentTool): void
  onBeforeToolCall(handler: BeforeToolHandler): void
  setStatus(key: string, text: string | undefined): void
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

const DEFAULT_BLOCK_REASON = '被扩展拦截'

interface LoadedExtension {
  name: string
  source: string
  tools: AgentTool[]
}

/**
 * 扩展加载器：串行执行每个扩展 factory，聚合工具 / before 钩子 / 状态栏文本。
 * 所有扩展共享同一份 statuses Map，任意写入都会触发 onChange 通知。
 */
export class ExtensionRunner {
  readonly #onChange?: (runner: ExtensionRunner) => void
  readonly #extensions: LoadedExtension[] = []
  readonly #tools: AgentTool[] = []
  readonly #handlers: BeforeToolHandler[] = []
  readonly #statuses = new Map<string, string>()

  constructor(options?: { onChange?: (runner: ExtensionRunner) => void }) {
    this.#onChange = options?.onChange
  }

  async load(extensions: ExtensionInput[]): Promise<void> {
    for (const ext of extensions) {
      const loaded: LoadedExtension = { name: ext.name, source: ext.source ?? 'inline', tools: [] }
      const api: ExtensionAPI = {
        registerTool: (tool: AgentTool) => {
          loaded.tools.push(tool)
          this.#tools.push(tool)
        },
        onBeforeToolCall: (handler: BeforeToolHandler) => {
          this.#handlers.push(handler)
        },
        setStatus: (key: string, text: string | undefined) => {
          if (text === undefined) this.#statuses.delete(key)
          else this.#statuses.set(key, text)
          this.#onChange?.(this)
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

  /** 按注册顺序执行 handler，首个 block 即短路返回；无 block 时返回 undefined。 */
  async runBeforeToolCall(input: {
    toolCallId: string
    toolName: string
    args: unknown
  }): Promise<{ block: true; reason: string; terminate?: boolean } | undefined> {
    for (const handler of this.#handlers) {
      const result = await handler(input)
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
}

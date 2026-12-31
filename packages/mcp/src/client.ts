import type { McpCallToolResult, McpClientOptions, McpServerConfig, McpToolInfo } from './types.ts'

interface JsonRpcResponse {
  jsonrpc?: string
  id?: number | string | null
  result?: unknown
  error?: { code?: number; message?: string; data?: unknown }
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (reason: Error) => void
  timer: ReturnType<typeof setTimeout>
  cleanup: () => void
}

const DEFAULT_TIMEOUT_MS = 30_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function waitWithTimeout(promise: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs)
    promise.then(
      () => {
        clearTimeout(timer)
        resolve(true)
        return undefined
      },
      () => {
        clearTimeout(timer)
        resolve(true)
        return undefined
      }
    )
  })
}

function stringEnv(extra?: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === 'string') env[key] = value
  }
  if (extra) Object.assign(env, extra)
  return env
}

export class McpStdioClient {
  readonly name: string
  readonly #config: McpServerConfig
  readonly #options: McpClientOptions
  #proc: Bun.PipedSubprocess | undefined
  #pending = new Map<number, PendingRequest>()
  #nextId = 1
  #buffer = ''
  #tools: McpToolInfo[] = []
  #closed = false
  #connected = false
  #closing?: Promise<void>

  constructor(config: McpServerConfig, options: McpClientOptions = {}) {
    if (!config.command || config.command.trim() === '') {
      throw new Error('MCP server command must not be empty')
    }
    this.#config = config
    this.#options = options
    this.name = options.name ?? config.command
  }

  get connected(): boolean {
    return this.#connected && !this.#closed
  }

  getTools(): McpToolInfo[] {
    return [...this.#tools]
  }

  async connect(): Promise<void> {
    if (this.#closed) throw new Error('MCP client is closed')
    if (this.#connected) return
    const proc: Bun.PipedSubprocess = Bun.spawn(
      [this.#config.command, ...(this.#config.args ?? [])],
      {
        ...(this.#options.cwd ? { cwd: this.#options.cwd } : {}),
        env: stringEnv(this.#config.env),
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe'
      }
    )
    this.#proc = proc
    void this.#readStdout(proc.stdout)
    void this.#readStderr(proc.stderr)
    void proc.exited.then((code) => {
      if (this.#closed) return undefined
      this.#closed = true
      this.#rejectAll(new Error(`MCP server "${this.name}" exited (code ${code})`))
      return undefined
    })

    try {
      await this.#request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'kern', version: '1.0.0' }
      })
      await this.#notify('notifications/initialized')
      this.#tools = await this.#listTools()
      this.#connected = true
    } catch (error) {
      await this.close().catch(() => {})
      throw error
    }
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<McpCallToolResult> {
    const result = await this.#request('tools/call', { name, arguments: args }, signal)
    if (!isRecord(result)) throw new Error(`MCP tool ${name} returned invalid result`)
    return result as McpCallToolResult
  }

  async close(): Promise<void> {
    if (this.#closing) return this.#closing
    this.#closing = this.#doClose()
    return this.#closing
  }

  /** 第二次 Ctrl+C 等强制退出场景：同步 SIGKILL，不等待事件循环。 */
  killSync(): void {
    const proc = this.#proc
    if (!proc) return
    this.#closed = true
    try {
      proc.kill('SIGKILL')
    } catch {
      // 进程已退出
    }
  }

  async #doClose(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    this.#rejectAll(new Error('MCP client closed'))
    const proc = this.#proc
    this.#proc = undefined
    if (!proc) return
    try {
      proc.stdin.end()
    } catch {
      // 忽略 stdin 已关闭
    }
    try {
      proc.kill('SIGTERM')
    } catch {
      // 进程已退出
    }
    const exitedGracefully = await waitWithTimeout(proc.exited, 2000)
    if (!exitedGracefully) {
      try {
        proc.kill('SIGKILL')
      } catch {
        // 进程已退出
      }
      await waitWithTimeout(proc.exited, 1000)
    }
  }

  async #listTools(): Promise<McpToolInfo[]> {
    const tools: McpToolInfo[] = []
    let cursor: string | undefined
    for (let page = 0; page < 20; page += 1) {
      const result = await this.#request('tools/list', cursor ? { cursor } : {})
      if (!isRecord(result) || !Array.isArray(result.tools)) {
        throw new Error('MCP tools/list returned invalid result')
      }
      for (const raw of result.tools) {
        if (!isRecord(raw) || typeof raw.name !== 'string' || raw.name === '') continue
        const tool: McpToolInfo = {
          name: raw.name,
          ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
          ...(isRecord(raw.inputSchema)
            ? { inputSchema: raw.inputSchema as Record<string, unknown> }
            : {})
        }
        tools.push(tool)
      }
      if (typeof result.nextCursor !== 'string' || result.nextCursor === '') break
      cursor = result.nextCursor
    }
    return tools
  }

  async #request(method: string, params?: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.#closed || !this.#proc) throw new Error(`MCP server "${this.name}" is not running`)
    if (signal?.aborted) throw new Error('Operation aborted')
    const id = this.#nextId
    this.#nextId += 1
    return new Promise<unknown>((resolve, reject) => {
      const onAbort = (): void => {
        const pending = this.#pending.get(id)
        if (!pending) return
        this.#pending.delete(id)
        pending.cleanup()
        reject(new Error('Operation aborted'))
      }
      const cleanup = (): void => {
        clearTimeout(pending.timer)
        signal?.removeEventListener('abort', onAbort)
      }
      const pending: PendingRequest = {
        resolve,
        reject,
        cleanup,
        timer: setTimeout(() => {
          const current = this.#pending.get(id)
          if (!current) return
          this.#pending.delete(id)
          current.cleanup()
          reject(new Error(`MCP request timed out: ${method}`))
        }, this.#options.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS)
      }
      this.#pending.set(id, pending)
      signal?.addEventListener('abort', onAbort, { once: true })
      void this.#send({
        jsonrpc: '2.0',
        id,
        method,
        ...(params !== undefined ? { params } : {})
      }).catch((error: unknown) => {
        const current = this.#pending.get(id)
        if (!current) return
        this.#pending.delete(id)
        current.cleanup()
        reject(error instanceof Error ? error : new Error(String(error)))
      })
    })
  }

  async #notify(method: string, params?: unknown): Promise<void> {
    await this.#send({ jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) })
  }

  async #send(message: Record<string, unknown>): Promise<void> {
    const proc = this.#proc
    if (!proc) throw new Error(`MCP server "${this.name}" is not running`)
    proc.stdin.write(`${JSON.stringify(message)}\n`)
    await proc.stdin.flush()
  }

  #rejectAll(error: Error): void {
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id)
      pending.cleanup()
      pending.reject(error)
    }
  }

  async #readStdout(stream: ReadableStream<Uint8Array>): Promise<void> {
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        this.#buffer += decoder.decode(value, { stream: true })
        let newlineIndex = this.#buffer.indexOf('\n')
        while (newlineIndex !== -1) {
          const line = this.#buffer.slice(0, newlineIndex).replace(/\r$/, '')
          this.#buffer = this.#buffer.slice(newlineIndex + 1)
          this.#handleLine(line)
          newlineIndex = this.#buffer.indexOf('\n')
        }
      }
      const tail = (this.#buffer + decoder.decode()).trim()
      if (tail !== '') this.#handleLine(tail)
    } catch {
      // 流关闭时忽略
    } finally {
      reader.releaseLock()
    }
  }

  async #readStderr(stream: ReadableStream<Uint8Array>): Promise<void> {
    const reader = stream.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let newlineIndex = buffer.indexOf('\n')
        while (newlineIndex !== -1) {
          const line = buffer.slice(0, newlineIndex).replace(/\r$/, '')
          buffer = buffer.slice(newlineIndex + 1)
          if (line !== '') this.#options.onStderr?.(line)
          newlineIndex = buffer.indexOf('\n')
        }
      }
      const tail = (buffer + decoder.decode()).trim()
      if (tail !== '') this.#options.onStderr?.(tail)
    } catch {
      // 流关闭时忽略
    } finally {
      reader.releaseLock()
    }
  }

  #handleLine(line: string): void {
    if (line.trim() === '') return
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return
    }
    if (!isRecord(parsed)) return
    const response = parsed as JsonRpcResponse
    if (typeof response.id !== 'number') return
    const pending = this.#pending.get(response.id)
    if (!pending) return
    this.#pending.delete(response.id)
    pending.cleanup()
    if (response.error) {
      const code = response.error.code ?? -1
      pending.reject(new Error(`MCP error ${code}: ${response.error.message ?? 'unknown error'}`))
      return
    }
    pending.resolve(response.result)
  }
}

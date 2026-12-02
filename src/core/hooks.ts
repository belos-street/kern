import type {
  Logger,
  Message,
  ModelChunk,
  ModelRequest,
  ModelResponse,
  ToolCall,
  ToolDecision,
  ToolResult,
  ToolSpec
} from './protocol.ts'
import type { RunLimits, RunState } from './state.ts'
import type { ObserverContext, RegisteredTool, RunContext, ToolCallContext } from './context.ts'
import type { AgentEvent } from './events.ts'
import { KernelError } from './errors.ts'
import type { ProviderError, ToolPipelineError } from './errors.ts'

type MaybePromise<T> = T | Promise<T>

export type Handler<TIn, TOut> = (input: TIn, ctx: RunContext) => Promise<TOut>
export type ChunkHandler<TIn, TChunk> = (input: TIn, ctx: RunContext) => AsyncGenerator<TChunk>
type ChunkWrapper<TIn, TChunk> = (
  input: TIn,
  ctx: RunContext,
  next: ChunkHandler<TIn, TChunk>
) => AsyncGenerator<TChunk>

/** 完整钩子清单（F-05：v0.1 冻结签名）。观察类容错；改写/闸门/洋葱抛错中止。 */
export interface AgentHooks {
  onRunStart?(state: Readonly<RunState>, ctx: ObserverContext): MaybePromise<void>
  onRunResume?(state: Readonly<RunState>, ctx: ObserverContext): MaybePromise<void>
  onRunSuspended?(state: Readonly<RunState>, ctx: ObserverContext): MaybePromise<void>
  onAfterModelCall?(res: ModelResponse, ctx: ObserverContext): MaybePromise<void>
  onRunEnd?(state: Readonly<RunState>, ctx: ObserverContext): MaybePromise<void>
  onError?(
    error: KernelError | ProviderError | ToolPipelineError,
    ctx: ObserverContext
  ): MaybePromise<void>
  onEvent?(event: AgentEvent, ctx: ObserverContext): void
  transformInput?(messages: Message[], ctx: RunContext): MaybePromise<Message[]>
  transformTools?(tools: ToolSpec[], ctx: RunContext): MaybePromise<ToolSpec[]>
  transformToolResult?(
    result: ToolResult,
    call: ToolCall,
    ctx: RunContext
  ): MaybePromise<ToolResult>
  transformEvent?(event: AgentEvent, ctx: RunContext): AgentEvent | null
  wrapModelCall?(
    req: ModelRequest,
    ctx: RunContext,
    next: ChunkHandler<ModelRequest, ModelChunk>
  ): AsyncGenerator<ModelChunk>
  wrapToolCall?(callCtx: ToolCallContext): Promise<ToolDecision>
  wrapToolExecution?(
    call: ToolCall,
    ctx: RunContext,
    next: Handler<ToolCall, ToolResult>
  ): Promise<ToolResult>
}

export interface KernelPlugin {
  name: string
  version?: string
  dependsOn?: string[]
  criticalHooks?: Array<Exclude<keyof AgentHooks, 'onEvent'>>
  configSchema?: { parse(value: unknown): unknown }
  setup?(ctx: SetupContext): MaybePromise<void>
  dispose?(): MaybePromise<void>
  hooks?: AgentHooks
}

export interface SetupContext {
  registerTool(def: RegisteredTool): void
  registerService<T>(name: string, service: T): void
  getService<T>(name: string): T | undefined
  config: unknown
  logger: Logger
}

export interface RuntimeOptions {
  plugins: KernelPlugin[]
  limits?: Partial<RunLimits>
  workspaceRoot?: string
  hookTimeoutMs?: number
}

/** AsyncGenerator 洋葱（注册序 = 外层优先）。 */
export function composeStream<TIn, TChunk>(
  wrappers: Array<ChunkWrapper<TIn, TChunk>>,
  core: ChunkHandler<TIn, TChunk>
): ChunkHandler<TIn, TChunk> {
  return wrappers.reduceRight<ChunkHandler<TIn, TChunk>>(
    (next, wrap) => (input, ctx) => wrap(input, ctx, next),
    core
  )
}

export async function pipeInput(
  plugins: KernelPlugin[],
  messages: Message[],
  ctx: RunContext
): Promise<Message[]> {
  let cur = messages
  for (const p of plugins) {
    if (p.hooks?.transformInput) cur = await p.hooks.transformInput(cur, ctx)
  }
  return cur
}

export async function pipeTools(
  plugins: KernelPlugin[],
  tools: ToolSpec[],
  ctx: RunContext
): Promise<ToolSpec[]> {
  let cur = tools
  for (const p of plugins) {
    if (p.hooks?.transformTools) cur = await p.hooks.transformTools(cur, ctx)
  }
  return cur
}

export async function pipeToolResult(
  plugins: KernelPlugin[],
  result: ToolResult,
  call: ToolCall,
  ctx: RunContext
): Promise<ToolResult> {
  let cur = result
  for (const p of plugins) {
    if (p.hooks?.transformToolResult) {
      cur = await p.hooks.transformToolResult(cur, call, ctx)
    }
  }
  return cur
}

/** wrapToolCall 前置闸门；任一 deny 即 deny，ToolSuspended 穿透。 */
export async function runToolGate(
  plugins: KernelPlugin[],
  callCtx: ToolCallContext
): Promise<ToolDecision> {
  for (const p of plugins) {
    const fn = p.hooks?.wrapToolCall
    if (fn && (await fn(callCtx)) === 'deny') return 'deny'
  }
  return 'allow'
}

/** 观察钩子：默认容错，criticalHooks 列出才中止。 */
export async function observe(
  plugins: KernelPlugin[],
  name: Exclude<keyof AgentHooks, 'onEvent'>,
  ctx: ObserverContext,
  invoke: (hooks: AgentHooks) => MaybePromise<void>
): Promise<void> {
  for (const plugin of plugins) {
    if (plugin.hooks === undefined) continue
    try {
      await invoke(plugin.hooks)
    } catch (error) {
      if (plugin.criticalHooks?.includes(name)) throw error
      ctx.logger.warn(`observer failed: ${name}`, {
        plugin: plugin.name,
        error: String(error)
      })
    }
  }
}

const TERMINAL_EVENTS = new Set(['error', 'run-finished', 'run-aborted', 'approval-requested'])
const fail = (msg: string): never => {
  throw new KernelError(msg, 'EVENT_TRANSFORM')
}

/** transformEvent 出站管道：同 type 改写，terminal 不可丢；抛错时 terminal 用原事件 + WARN。 */
export function pipeEvent(
  plugins: KernelPlugin[],
  event: AgentEvent,
  ctx: RunContext
): AgentEvent | null {
  let cur = event
  for (const plugin of plugins) {
    const fn = plugin.hooks?.transformEvent
    if (fn === undefined) continue
    let next: AgentEvent | null
    try {
      next = fn(cur, ctx)
    } catch (error) {
      if (TERMINAL_EVENTS.has(cur.type)) {
        ctx.logger.warn(`transformEvent failed: ${cur.type}`, {
          plugin: plugin.name,
          error: String(error)
        })
        continue
      }
      throw error
    }
    if (next === null) {
      if (TERMINAL_EVENTS.has(cur.type)) fail(`terminal event dropped: ${cur.type}`)
      return null
    }
    if (next.type !== cur.type) fail(`event type changed: ${cur.type}`)
    cur = next
  }
  return cur
}

/** onEvent 有界队列：只入队不 await，满时丢最旧并计数。 */
export class ObserverQueue {
  private readonly buffer: AgentEvent[] = []
  private dropped = 0
  private draining = false

  constructor(
    private readonly plugins: KernelPlugin[],
    private readonly ctx: ObserverContext,
    private readonly maxItems = 256
  ) {}

  push(event: AgentEvent): void {
    if (this.buffer.length >= this.maxItems) {
      this.buffer.shift()
      this.dropped += 1
      this.ctx.logger.warn('onEvent queue full; dropped oldest', {
        dropped: this.dropped
      })
    }
    this.buffer.push(event)
    if (!this.draining) {
      this.draining = true
      queueMicrotask(() => this.drain())
    }
  }

  flush(): void {
    this.drain()
  }

  private drain(): void {
    while (this.buffer.length > 0) {
      const event = this.buffer.shift()
      if (event === undefined) break
      for (const plugin of this.plugins) {
        const fn = plugin.hooks?.onEvent
        if (fn === undefined) continue
        try {
          fn(event, this.ctx)
        } catch (error) {
          this.ctx.logger.warn('onEvent failed', {
            plugin: plugin.name,
            error: String(error)
          })
        }
      }
    }
    this.draining = false
  }
}

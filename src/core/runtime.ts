import type { Logger, MetadataScope, ModelProvider, Principal } from './protocol.ts'
import type { Checkpointer, RunState } from './state.ts'
import { createRunState, isTerminalStatus } from './state.ts'
import type { RegisteredTool, RunContext, ServiceRegistry } from './context.ts'
import { KernelError, ThreadBusyError, ThreadNotResumableError } from './errors.ts'
import type { AgentEvent } from './events.ts'
import { envelope } from './events.ts'
import type { KernelPlugin, RuntimeOptions, SetupContext } from './hooks.ts'
import { ObserverQueue, pipeEvent } from './hooks.ts'
import type { LoopDeps } from './loop.ts'
import { runLoop } from './loop.ts'

export interface StreamRequest {
  threadId: string
  input: string
  principal?: Principal
  signal?: AbortSignal
}

export interface ResumeRequest {
  threadId: string
  approvalId?: string
  decision?: 'allow' | 'deny'
  reason?: string
  signal?: AbortSignal
}

export interface Runtime {
  stream(req: StreamRequest): AsyncGenerator<AgentEvent>
  resume(req: ResumeRequest): AsyncGenerator<AgentEvent>
  close(): Promise<void>
}

const DEFAULT_LIMITS = { maxIterations: 25, maxTotalSteps: 10000 }

const consoleLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: (m, meta) => console.warn(m, meta ?? {}),
  error: (m, meta) => console.error(m, meta ?? {})
}

function topoSort(plugins: KernelPlugin[]): KernelPlugin[] {
  const byName = new Map<string, KernelPlugin>()
  for (const p of plugins) {
    if (byName.has(p.name)) throw new KernelError(`duplicate plugin: ${p.name}`, 'PLUGIN_CONFLICT')
    byName.set(p.name, p)
  }
  const visited = new Set<string>()
  const result: KernelPlugin[] = []
  const visit = (p: KernelPlugin, stack: Set<string>): void => {
    if (visited.has(p.name)) return
    if (stack.has(p.name)) throw new KernelError(`plugin cycle: ${p.name}`, 'PLUGIN_CYCLE')
    stack.add(p.name)
    for (const dep of p.dependsOn ?? []) {
      const target = byName.get(dep)
      if (target === undefined)
        throw new KernelError(`missing dependency: ${dep}`, 'PLUGIN_DEPENDENCY')
      visit(target, stack)
    }
    stack.delete(p.name)
    visited.add(p.name)
    result.push(p)
  }
  for (const p of plugins) visit(p, new Set())
  return result
}

function metadataScope(state: RunState, pluginName: string): MetadataScope {
  const key = `plugin:${pluginName}`
  const ns = (): Record<string, unknown> => (state.metadata[key] ??= {}) as Record<string, unknown>
  return {
    get: <T>(k: string) => ns()[k] as T | undefined,
    set: (k, value) => {
      ns()[k] = value
    },
    delete: (k) => {
      delete ns()[k]
    }
  }
}

function requireService<T>(registry: ServiceRegistry, name: string): T {
  const service = registry.get<T>(name)
  if (service === undefined) {
    throw new KernelError(`missing required service: ${name}`, 'MISSING_SERVICE')
  }
  return service
}

interface Shared {
  state?: RunState
  ctx?: RunContext
  queue?: ObserverQueue
}

const RUN_TERMINAL = new Set(['run-finished', 'run-aborted', 'error'])

const fail = (msg: string, code: string): never => {
  throw new KernelError(msg, code)
}

// F-02 手写 facade：return/throw 先同步 abort 再委托收口；M-01 断连合成走观察通道
function facade(
  inner: AsyncGenerator<AgentEvent>,
  controller: AbortController,
  shared: Shared,
  plugins: KernelPlugin[]
): AsyncGenerator<AgentEvent> {
  const iterator = inner[Symbol.asyncIterator]()
  let done = false
  let terminalEmitted = false

  const emit = (event: AgentEvent): AgentEvent | null => {
    if (shared.ctx === undefined) return event
    const out = pipeEvent(plugins, event, shared.ctx)
    if (out !== null) {
      shared.queue?.push(out)
      if (RUN_TERMINAL.has(out.type)) terminalEmitted = true
    }
    return out
  }

  const synthesize = (inflight: RunState['pendingToolCalls']): void => {
    const state = shared.state
    if (terminalEmitted || state === undefined || state.status !== 'aborted') return
    for (const p of inflight) {
      if (p.status === 'completed') continue
      emit(
        envelope(state, { type: 'tool-call-cancelled', toolCallId: p.call.id, reason: 'aborted' })
      )
    }
    emit(envelope(state, { type: 'run-aborted', reason: 'aborted' }))
    shared.queue?.flush()
  }

  return {
    [Symbol.asyncIterator]() {
      return this
    },
    async next() {
      if (done) return { value: undefined as never, done: true as const }
      for (;;) {
        const r = await iterator.next().catch((err: unknown) => {
          done = true
          shared.queue?.flush() // 异常路径也要交付已观察事件（P3-7）
          throw err
        })
        if (r.done) {
          done = true
          shared.queue?.flush()
          return { value: undefined as never, done: true as const }
        }
        const out = emit(r.value)
        if (out !== null) return { value: out, done: false as const }
      }
    },
    async return(value?: unknown) {
      if (done) return { value: value as never, done: true as const }
      const inflight = shared.state?.pendingToolCalls.slice() ?? []
      controller.abort() // 同步 abort，取消 in-flight I/O
      const r = await iterator.return(value as never)
      done = true
      synthesize(inflight)
      return { value: r.value as never, done: true as const }
    },
    async throw(err?: unknown) {
      if (done) throw err
      controller.abort()
      done = true
      try {
        return await iterator.throw(err)
      } finally {
        shared.queue?.flush()
      }
    },
    async [Symbol.asyncDispose]() {
      await this.return(undefined)
    }
  }
}

export async function createRuntime(options: RuntimeOptions): Promise<Runtime> {
  const tools = new Map<string, RegisteredTool>()
  const services = new Map<string, unknown>()
  const logger = consoleLogger
  const limits = { ...DEFAULT_LIMITS, ...options.limits }
  const registry: ServiceRegistry = {
    get<T>(name: string): T | undefined {
      return services.get(name) as T | undefined
    }
  }

  const setupOrder = topoSort(options.plugins)
  for (const plugin of setupOrder) {
    const setupCtx: SetupContext = {
      registerTool(def) {
        if (tools.has(def.spec.name)) fail(`duplicate tool: ${def.spec.name}`, 'CONFLICT')
        tools.set(def.spec.name, def)
      },
      registerService(name, service) {
        if (services.has(name)) fail(`duplicate service: ${name}`, 'CONFLICT')
        services.set(name, service)
      },
      getService: registry.get,
      config: undefined,
      logger
    }
    await plugin.setup?.(setupCtx)
  }

  const provider = requireService<ModelProvider>(registry, 'provider')
  const checkpointer = requireService<Checkpointer>(registry, 'checkpointer')
  const deps: LoopDeps = { plugins: options.plugins, tools, model: provider.id } // hook 序 = 注册序
  const held = new Set<string>() // 进程内 per-thread 锁；先锁后 load，ThreadBusyError 优先

  const buildCtx = (state: RunState, signal: AbortSignal): RunContext => ({
    runId: state.runId,
    threadId: state.threadId,
    limits,
    signal,
    principal: state.principal,
    state,
    getUsage: () => state.usage,
    logger,
    services: registry,
    checkpointer,
    provider,
    metadata: (name) => metadataScope(state, name)
  })

  const launch = (
    threadId: string,
    reqSignal: AbortSignal | undefined,
    prepare: (loaded: RunState | null) => Promise<{ state: RunState; isResume: boolean }>
  ): AsyncGenerator<AgentEvent> => {
    const controller = new AbortController()
    const signal = reqSignal ? AbortSignal.any([reqSignal, controller.signal]) : controller.signal
    const shared: Shared = {}

    async function* inner(): AsyncGenerator<AgentEvent> {
      if (held.has(threadId)) throw new ThreadBusyError(threadId)
      held.add(threadId)
      try {
        const loaded = await checkpointer.load(threadId)
        const { state, isResume } = await prepare(loaded)
        const ctx = buildCtx(state, signal)
        shared.state = state
        shared.ctx = ctx
        shared.queue = new ObserverQueue(options.plugins, {
          runId: ctx.runId,
          threadId: ctx.threadId,
          signal,
          logger,
          metadata: ctx.metadata
        })
        yield* runLoop(state, ctx, deps, isResume)
      } finally {
        held.delete(threadId)
      }
    }

    return facade(inner(), controller, shared, options.plugins)
  }

  return {
    stream(req) {
      return launch(req.threadId, req.signal, async (loaded) => {
        if (loaded === null) {
          const state = createRunState(req.threadId)
          state.principal = req.principal
          state.messages.push({ role: 'user', content: [{ type: 'text', text: req.input }] })
          return { state, isResume: false }
        }
        if (!isTerminalStatus(loaded.status)) {
          throw new ThreadNotResumableError(req.threadId)
        }
        loaded.status = 'running' // 终态开新 run：重置 run 级，保留 thread 级
        loaded.runId = crypto.randomUUID()
        loaded.phase = 'model'
        loaded.seq = 0
        loaded.runStep = 0
        loaded.runUsage = { inputTokens: 0, outputTokens: 0 }
        loaded.pendingToolCalls = []
        loaded.pendingApprovals = []
        loaded.messages.push({ role: 'user', content: [{ type: 'text', text: req.input }] })
        return { state: loaded, isResume: false }
      })
    },

    resume(req) {
      return launch(req.threadId, req.signal, async (loaded) => {
        if (loaded === null || isTerminalStatus(loaded.status)) {
          throw new ThreadNotResumableError(req.threadId)
        }
        // running = 崩溃残留；sideEffect 恢复留 v0.3，先拒绝而不是无条件重放（P1-5）
        if (loaded.status === 'running') throw new ThreadNotResumableError(req.threadId)
        if (loaded.status === 'awaiting-approval' && req.decision !== undefined) {
          const approval = loaded.pendingApprovals.find((a) => a.approvalId === req.approvalId)
          if (approval === undefined) {
            throw new KernelError(`approval not found: ${req.approvalId}`, 'APPROVAL_NOT_FOUND')
          }
          approval.decision = req.decision
          approval.decidedAt = Date.now()
          loaded.status = 'running'
          await checkpointer.save(loaded) // ③b 审批决策落盘
        }
        return { state: loaded, isResume: true }
      })
    },

    async close() {
      for (const plugin of [...setupOrder].reverse()) await plugin.dispose?.()
    }
  }
}

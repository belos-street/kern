import type { Logger, ToolCall, ToolResult } from './protocol.ts'
import type { PendingApproval, PendingCall, RunState } from './state.ts'
import { failResult } from './state.ts'
import type {
  PermissionSet,
  RegisteredTool,
  RunContext,
  ToolCallContext,
  ToolContext,
  ToolContextFactory
} from './context.ts'
import { CheckpointError, isAbortError, ToolPipelineError, ToolSuspended } from './errors.ts'
import type { AgentEvent } from './events.ts'
import { envelope } from './events.ts'
import { pipeToolResult, runToolGate } from './hooks.ts'
import type { LoopDeps } from './loop.ts'

const allowAll: PermissionSet = { can: () => true, requiresApproval: () => false }

class EventQueue implements AsyncIterable<AgentEvent> {
  private readonly buffer: AgentEvent[] = []
  private readonly waiters: Array<(r: IteratorResult<AgentEvent>) => void> = []
  private dropped = 0
  private closed = false

  constructor(
    private readonly logger: Logger,
    private readonly maxItems = 256
  ) {}

  push(event: AgentEvent): void {
    if (this.closed) return
    const waiter = this.waiters.shift()
    if (waiter !== undefined) {
      waiter({ value: event, done: false })
      return
    }
    if (this.buffer.length >= this.maxItems) {
      this.buffer.shift()
      this.dropped += 1
      this.logger.warn('tool output queue full; dropped oldest', {
        dropped: this.dropped
      })
    }
    this.buffer.push(event)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const w of this.waiters.splice(0)) w({ value: undefined as never, done: true })
  }

  async next(): Promise<IteratorResult<AgentEvent>> {
    const buffered = this.buffer.shift()
    if (buffered !== undefined) return { value: buffered, done: false }
    if (this.closed) return { value: undefined as never, done: true }
    return new Promise((resolve) => this.waiters.push(resolve))
  }

  [Symbol.asyncIterator](): AsyncIterator<AgentEvent> {
    return this
  }
}

async function checkpoint(ctx: RunContext, state: RunState): Promise<void> {
  try {
    await ctx.checkpointer.save(state)
  } catch (err) {
    throw new CheckpointError('checkpoint save failed', err)
  }
}

const findApproval = (state: RunState, callId: string): PendingApproval | undefined =>
  state.pendingApprovals.find((a) => a.toolCallId === callId)

function needsApproval(
  tool: RegisteredTool | undefined,
  call: ToolCall,
  state: RunState,
  perms: PermissionSet
): boolean {
  // 校验先于审批（05 §4）：非法入参不产生审批请求
  if (tool !== undefined && !tool.validate(call.input).ok) return false
  const existing = findApproval(state, call.id)
  if (existing !== undefined) return existing.decision === undefined
  return tool?.requiresApproval === true || perms.requiresApproval(call.name, call.input)
}

function createApproval(call: ToolCall): PendingApproval {
  return {
    approvalId: `approval-${call.id}`,
    toolCallId: call.id,
    call,
    requestedAt: Date.now(),
    options: ['allow', 'deny']
  }
}

async function pool(
  items: PendingCall[],
  limit: number,
  fn: (item: PendingCall) => Promise<void>
): Promise<void> {
  let index = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const item = items[index]
      index += 1
      if (item !== undefined) await fn(item)
    }
  })
  await Promise.all(workers)
}

async function runOne(
  state: RunState,
  ctx: RunContext,
  deps: LoopDeps,
  pending: PendingCall,
  perms: PermissionSet,
  principal: RunContext['principal'],
  push: (event: AgentEvent) => void
): Promise<void> {
  const call = pending.call
  const tool = deps.tools.get(call.name)
  const finish = async (result: ToolResult, event: AgentEvent): Promise<void> => {
    pending.status = 'completed'
    pending.result = result
    await checkpoint(ctx, state) // ④b
    push(event)
  }
  const completed = (result: ToolResult): Promise<void> =>
    finish(result, envelope(state, { type: 'tool-call-completed', call, result }))
  const cancelled = (result: ToolResult, reason: 'denied' | 'expired'): Promise<void> =>
    finish(result, envelope(state, { type: 'tool-call-cancelled', toolCallId: call.id, reason }))

  if (tool === undefined) {
    await completed(failResult('TOOL_NOT_FOUND', `unknown tool: ${call.name}`))
    return
  }
  // 校验失败：completed(ok:false)，不发 started（F-03 单向配对）
  const validated = tool.validate(call.input)
  if (!validated.ok) {
    await completed(failResult('VALIDATION_FAILED', validated.error))
    return
  }

  // 已落盘的审批决策：deny / 过期直接归一，绝不执行（06 审批状态矩阵）
  const approval = findApproval(state, call.id)
  if (approval !== undefined) {
    const expired = approval.expiresAt !== undefined && Date.now() > approval.expiresAt
    if (expired || approval.decision === 'deny') {
      const reason = expired ? 'expired' : 'denied'
      const code = expired ? 'APPROVAL_EXPIRED' : 'APPROVAL_DENIED'
      await cancelled(failResult(code, `approval ${reason}`), reason)
      return
    }
  }

  const controller = new AbortController()
  const link = (): void => controller.abort()
  if (ctx.signal.aborted) controller.abort()
  else ctx.signal.addEventListener('abort', link)
  let settled = false
  const toolCtx: ToolContext = {
    signal: controller.signal,
    principal,
    permissions: perms,
    logger: ctx.logger,
    services: ctx.services,
    emitOutput(chunk) {
      if (settled) return
      const body = { type: 'tool-output-delta', toolCallId: call.id, ...chunk } as const
      push(envelope(state, body))
    }
  }
  const callCtx: ToolCallContext = {
    state,
    call,
    pendingCall: pending,
    approval,
    toolContext: toolCtx
  }

  try {
    if ((await runToolGate(deps.plugins, callCtx)) === 'deny') {
      await cancelled(failResult('APPROVAL_DENIED', 'denied by wrapToolCall'), 'denied')
      return
    }
    pending.status = 'running' // ④a
    pending.attemptId = crypto.randomUUID()
    await checkpoint(ctx, state)
    push(
      envelope(state, {
        type: 'tool-call-started',
        toolCallId: call.id,
        name: call.name
      })
    )

    // 内核 timeout 是硬上限（F-07）：工具不配合 signal 也必须收口
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const execution = tool.execute(validated.value, toolCtx)
    execution.catch(() => {}) // race 落败后避免未处理拒绝
    let result: ToolResult
    try {
      result = await Promise.race([
        execution,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true
            controller.abort()
            reject(new Error('tool timeout'))
          }, tool.timeoutMs)
        })
      ])
    } catch (err) {
      if (timedOut) result = failResult('TOOL_TIMEOUT', `timeout after ${tool.timeoutMs}ms`)
      else if (isAbortError(err)) throw err
      else if (err instanceof ToolSuspended)
        throw new ToolPipelineError('ToolSuspended leaked from execute')
      else
        result = failResult(
          'TOOL_EXECUTION_ERROR',
          err instanceof Error ? err.message : String(err)
        )
    } finally {
      clearTimeout(timer)
      settled = true
    }
    result = await pipeToolResult(deps.plugins, result, call, ctx)
    await completed(result)
  } finally {
    ctx.signal.removeEventListener('abort', link)
  }
}

async function schedule(
  state: RunState,
  ctx: RunContext,
  deps: LoopDeps,
  perms: PermissionSet,
  principal: RunContext['principal'],
  push: (event: AgentEvent) => void
): Promise<void> {
  const calls = state.pendingToolCalls
  let index = 0
  while (index < calls.length) {
    const pending = calls[index]
    if (pending === undefined) break
    if (pending.status === 'completed') {
      index += 1
      continue
    }
    const tool = deps.tools.get(pending.call.name)
    // 硬下限：requiresApproval 且无 decision 必挂起（F-06）
    if (needsApproval(tool, pending.call, state, perms)) {
      throw new ToolSuspended(createApproval(pending.call))
    }
    if (tool?.concurrencySafe === true) {
      const group: PendingCall[] = []
      while (index < calls.length) {
        const cur = calls[index]
        if (cur === undefined) break
        const curTool = deps.tools.get(cur.call.name)
        if (
          cur.status === 'completed' ||
          curTool?.concurrencySafe !== true ||
          needsApproval(curTool, cur.call, state, perms)
        ) {
          break
        }
        group.push(cur)
        index += 1
      }
      await pool(group, 4, (item) => runOne(state, ctx, deps, item, perms, principal, push))
    } else {
      await runOne(state, ctx, deps, pending, perms, principal, push)
      index += 1
    }
  }
}

/** 工具执行管线（design 05 §4）；ToolSuspended 穿透给 loop 收口。 */
export async function* executeTools(
  state: RunState,
  ctx: RunContext,
  deps: LoopDeps
): AsyncGenerator<AgentEvent> {
  const factory = ctx.services.get<ToolContextFactory>('toolContextFactory')
  const created = factory?.create({ principal: state.principal, run: ctx })
  const perms = created?.permissions ?? allowAll
  const principal = created?.principal ?? state.principal
  const queue = new EventQueue(ctx.logger)
  const push = (event: AgentEvent): void => queue.push(event)
  let failure: unknown
  let suspended: ToolSuspended | undefined

  const scheduler = (async () => {
    try {
      await schedule(state, ctx, deps, perms, principal, push)
    } catch (err) {
      if (err instanceof ToolSuspended) suspended = err
      else failure = err
    } finally {
      queue.close()
    }
  })()

  for await (const event of queue) yield event
  await scheduler
  if (failure !== undefined) throw failure
  if (suspended !== undefined) throw suspended
}

import type {
  AssistantContent,
  AssistantMessage,
  FinishReason,
  ModelRequest,
  ModelResponse,
  ToolMessage,
  Usage
} from './protocol.ts'
import type { PendingCall, RunState } from './state.ts'
import { addUsage, failResult } from './state.ts'
import type { ObserverContext, RegisteredTool, RunContext } from './context.ts'
import {
  CheckpointError,
  isAbortError,
  KernelError,
  MaxIterationsError,
  MaxTotalStepsError,
  ProviderError,
  ToolPipelineError,
  ToolSuspended
} from './errors.ts'
import type { AgentEvent, AgentEventBody } from './events.ts'
import { envelope } from './events.ts'
import type { KernelPlugin } from './hooks.ts'
import { composeStream, observe, pipeInput, pipeTools } from './hooks.ts'
import { executeTools } from './tools.ts'

export interface LoopDeps {
  plugins: KernelPlugin[]
  tools: Map<string, RegisteredTool>
  model: string
}

function toAssistantMessage(res: ModelResponse): AssistantMessage {
  const content: AssistantContent[] = []
  if (res.text.length > 0) content.push({ type: 'text', text: res.text })
  for (const call of res.toolCalls) content.push({ type: 'tool-use', call })
  return { role: 'assistant', content }
}

function toToolMessages(calls: PendingCall[]): ToolMessage[] {
  return calls.map((p) => ({
    role: 'tool',
    toolCallId: p.call.id,
    content: (p.result ?? failResult('RUN_ENDED', 'tool result missing')).content
  }))
}

function toKernelError(err: unknown): KernelError | ProviderError | ToolPipelineError {
  if (
    err instanceof KernelError ||
    err instanceof ProviderError ||
    err instanceof ToolPipelineError
  ) {
    return err
  }
  if (err instanceof ToolSuspended) {
    return new ToolPipelineError('ToolSuspended leaked outside the gate')
  }
  return new KernelError(err instanceof Error ? err.message : String(err))
}

async function* toGen<T>(source: AsyncIterable<T>): AsyncGenerator<T> {
  yield* source
}

async function* callModel(
  state: RunState,
  ctx: RunContext,
  deps: LoopDeps,
  obs: ObserverContext
): AsyncGenerator<AgentEvent, ModelResponse> {
  const messages = await pipeInput(deps.plugins, state.messages, ctx)
  const specs = Array.from(deps.tools.values(), (t) => t.spec)
  const tools = await pipeTools(deps.plugins, specs, ctx)
  const req: ModelRequest = {
    model: deps.model,
    messages,
    tools,
    signal: ctx.signal
  }
  const wrappers = deps.plugins.flatMap((p) =>
    p.hooks?.wrapModelCall ? [p.hooks.wrapModelCall] : []
  )
  const stream = composeStream(wrappers, (r, c) => toGen(c.provider.stream(r)))(req, ctx)

  let text = ''
  const toolCalls: ModelResponse['toolCalls'] = []
  let usage: Usage = { inputTokens: 0, outputTokens: 0 }
  let finishReason: FinishReason = 'stop'

  for await (const chunk of stream) {
    switch (chunk.type) {
      case 'text-delta':
        text += chunk.delta
        yield envelope(state, { type: 'text-delta', delta: chunk.delta })
        break
      case 'reasoning-delta':
        yield envelope(state, { type: 'reasoning-delta', delta: chunk.delta })
        break
      case 'tool-call':
        toolCalls.push(chunk.call)
        break
      case 'usage':
        usage = chunk.usage
        break
      case 'done':
        finishReason = chunk.finishReason
        break
      case 'tool-call-started':
        break // chunk 级早提示，不转发为 agent event（M-02）
    }
  }
  const res: ModelResponse = { text, toolCalls, usage, finishReason }
  await observe(deps.plugins, 'onAfterModelCall', obs, (h) => h.onAfterModelCall?.(res, obs))
  return res
}

/** Agent Loop 状态机（design 02 §3）：五保存点 + phase 重入 + 统一收口。 */
export async function* runLoop(
  state: RunState,
  ctx: RunContext,
  deps: LoopDeps,
  isResume: boolean
): AsyncGenerator<AgentEvent> {
  let finalized = false
  const obs: ObserverContext = {
    runId: ctx.runId,
    threadId: ctx.threadId,
    signal: ctx.signal,
    logger: ctx.logger,
    metadata: ctx.metadata
  }
  const watch = (
    name: Parameters<typeof observe>[1],
    invoke: Parameters<typeof observe>[3]
  ): Promise<void> => observe(deps.plugins, name, obs, invoke)

  const checkpoint = async (): Promise<void> => {
    try {
      await ctx.checkpointer.save(state)
    } catch (err) {
      throw new CheckpointError('checkpoint save failed', err)
    }
  }

  const persistTerminal = async (outcome: 'done' | 'error' | 'aborted'): Promise<void> => {
    if (finalized) return
    finalized = true
    for (const p of state.pendingToolCalls) {
      if (p.result === undefined) {
        p.result = failResult('RUN_ENDED', `run ${outcome} before tool completed`)
      }
    }
    if (state.pendingToolCalls.length > 0) {
      state.messages.push(...toToolMessages(state.pendingToolCalls))
      state.pendingToolCalls = []
    }
    state.pendingApprovals = []
    state.status = outcome
    await checkpoint()
  }

  async function* finalize(
    outcome: 'done' | 'error' | 'aborted',
    body: AgentEventBody
  ): AsyncGenerator<AgentEvent> {
    if (finalized) return
    const event = envelope(state, body) // F-01：终态也先预留 seq 再落盘
    await persistTerminal(outcome)
    if (outcome === 'error' && body.type === 'error') {
      await watch('onError', (h) => h.onError?.(body.error, obs))
    } else {
      await watch('onRunEnd', (h) => h.onRunEnd?.(state, obs))
    }
    yield event
  }

  try {
    if (isResume) {
      await watch('onRunResume', (h) => h.onRunResume?.(state, obs))
      yield envelope(state, {
        type: 'run-resumed',
        threadId: state.threadId,
        phase: state.phase
      })
    } else {
      await watch('onRunStart', (h) => h.onRunStart?.(state, obs))
      yield envelope(state, { type: 'run-started', threadId: state.threadId })
    }

    while (state.runStep < ctx.limits.maxIterations) {
      if (state.totalSteps >= ctx.limits.maxTotalSteps) {
        throw new MaxTotalStepsError(state.totalSteps)
      }

      if (state.phase === 'model') {
        await checkpoint() // ① turn 开始
        yield envelope(state, { type: 'turn-started', runStep: state.runStep })
        const res = yield* callModel(state, ctx, deps, obs)
        state.runUsage = addUsage(state.runUsage, res.usage)
        state.usage = addUsage(state.usage, res.usage)

        if (res.toolCalls.length === 0) {
          state.messages.push(toAssistantMessage(res))
          state.runStep += 1 // 自然终止也是一个 turn（F-04）
          state.totalSteps += 1
          yield* finalize('done', {
            type: 'run-finished',
            output: res.text,
            finishReason: res.finishReason,
            usageDelta: res.usage,
            runUsage: state.runUsage,
            threadUsage: state.usage
          })
          return
        }
        state.messages.push(toAssistantMessage(res)) // ③ tool_use 先入 messages
        state.pendingToolCalls = res.toolCalls.map((call) => ({
          call,
          status: 'pending' as const
        }))
        state.phase = 'tools'
        await checkpoint()
      }

      if (state.phase === 'tools') {
        try {
          yield* executeTools(state, ctx, deps)
        } catch (err) {
          if (err instanceof ToolSuspended) {
            state.status = 'awaiting-approval'
            if (!state.pendingApprovals.some((a) => a.approvalId === err.approval.approvalId)) {
              state.pendingApprovals.push(err.approval)
            }
            // F-01：挂起事件先预留 seq，再落盘，最后 yield
            const approvalEvent = envelope(state, {
              type: 'approval-requested',
              approvalId: err.approval.approvalId,
              call: err.approval.call,
              options: err.approval.options,
              expiresAt: err.approval.expiresAt
            })
            await checkpoint() // ③ 审批扩展
            await watch('onRunSuspended', (h) => h.onRunSuspended?.(state, obs))
            yield approvalEvent
            return
          }
          throw err
        }
        state.messages.push(...toToolMessages(state.pendingToolCalls))
        state.pendingToolCalls = []
        state.phase = 'turn-end'
        await checkpoint() // ②a 回填后、计数前
      }

      if (state.phase === 'turn-end') {
        yield envelope(state, { type: 'turn-finished', runStep: state.runStep })
        state.runStep += 1
        state.totalSteps += 1
        state.phase = 'model'
        await checkpoint() // ②b 计数后
      }
    }

    const limitErr = new MaxIterationsError(state.runStep)
    yield* finalize('error', { type: 'error', error: limitErr })
    throw limitErr
  } catch (err) {
    if (isAbortError(err)) {
      for (const p of state.pendingToolCalls) {
        if (p.status !== 'completed') {
          yield envelope(state, {
            type: 'tool-call-cancelled',
            toolCallId: p.call.id,
            reason: 'aborted'
          })
        }
      }
      yield* finalize('aborted', { type: 'run-aborted', reason: 'aborted' })
    } else {
      yield* finalize('error', { type: 'error', error: toKernelError(err) })
    }
    throw err
  } finally {
    // 消费者 break：落盘终态；审批挂起保持挂起；锁由 runtime 释放
    if (!finalized && state.status !== 'awaiting-approval') {
      await persistTerminal('aborted')
      await watch('onRunEnd', (h) => h.onRunEnd?.(state, obs))
    }
  }
}

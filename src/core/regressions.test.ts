import { describe, expect, test } from 'bun:test'
import type { ModelChunk, ModelProvider, ToolCall } from './protocol.ts'
import type { RegisteredTool } from './context.ts'
import { createRunState, okResult } from './state.ts'
import { CheckpointError, MaxIterationsError, MaxTotalStepsError } from './errors.ts'
import type { AgentEvent } from './events.ts'
import type { KernelPlugin } from './hooks.ts'
import { createRuntime } from './runtime.ts'
import { MemoryCheckpointer, memoryCheckpointerPlugin } from '../plugins/checkpointer-memory.ts'

const call: ToolCall = { id: 'call-1', name: 'echo', input: {} }

const textTurn = (text: string): ModelChunk[] => [
  { type: 'text-delta', delta: text },
  { type: 'done', finishReason: 'stop' }
]

const toolTurn = (...calls: ToolCall[]): ModelChunk[] => [
  ...calls.map((c) => ({ type: 'tool-call' as const, call: c })),
  { type: 'done', finishReason: 'tool-calls' }
]

/** 脚本化 Provider：用尽脚本后重复最后一步，便于验证终止条件。 */
function scripted(steps: ModelChunk[][]): KernelPlugin {
  let index = 0
  const provider: ModelProvider = {
    id: 'scripted',
    async *stream() {
      const step = steps[index] ?? steps[steps.length - 1] ?? []
      index += 1
      for (const c of step) yield c
    }
  }
  return { name: 'scripted', setup: (ctx) => ctx.registerService('provider', provider) }
}

function toolPlugin(tool: RegisteredTool): KernelPlugin {
  return { name: `tool-${tool.spec.name}`, setup: (ctx) => ctx.registerTool(tool) }
}

function makeTool(over: Partial<RegisteredTool> = {}): RegisteredTool {
  return {
    spec: { name: 'echo', description: 'echo', jsonSchema: {} },
    validate: () => ({ ok: true, value: {} }),
    timeoutMs: 1000,
    concurrencySafe: true,
    execute: async () => okResult('ok'),
    ...over
  }
}

async function collect(stream: AsyncGenerator<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const e of stream) events.push(e)
  return events
}

function runtime(
  plugins: KernelPlugin[],
  limits?: { maxIterations?: number; maxTotalSteps?: number }
) {
  return createRuntime({ plugins: [...plugins, memoryCheckpointerPlugin()], limits })
}

describe('termination conditions', () => {
  test('maxIterations emits error then throws', async () => {
    const rt = await runtime([scripted([toolTurn(call)]), toolPlugin(makeTool())], {
      maxIterations: 2
    })
    const events: AgentEvent[] = []
    await expect(
      (async () => {
        for await (const e of rt.stream({ threadId: 't1', input: 'hi' })) events.push(e)
      })()
    ).rejects.toBeInstanceOf(MaxIterationsError)
    expect(events.some((e) => e.type === 'error')).toBe(true)
    await rt.close()
  })

  test('maxTotalSteps caps a long-lived thread', async () => {
    const rt = await runtime(
      [scripted([toolTurn(call), textTurn('unused')]), toolPlugin(makeTool())],
      {
        maxTotalSteps: 1
      }
    )
    const events: AgentEvent[] = []
    await expect(
      (async () => {
        for await (const e of rt.stream({ threadId: 't1', input: 'hi' })) events.push(e)
      })()
    ).rejects.toBeInstanceOf(MaxTotalStepsError)
    expect(events.some((e) => e.type === 'error')).toBe(true)
    await rt.close()
  })

  test('timeout is a hard bound even if the tool ignores the signal (P1-2)', async () => {
    const stubborn = makeTool({ timeoutMs: 30, execute: () => new Promise(() => {}) })
    const rt = await runtime([scripted([toolTurn(call), textTurn('after')]), toolPlugin(stubborn)])
    const startedAt = Date.now()
    const events = await collect(rt.stream({ threadId: 't1', input: 'hi' }))
    expect(Date.now() - startedAt).toBeLessThan(1000)
    expect(events.find((e) => e.type === 'tool-call-completed')).toMatchObject({
      type: 'tool-call-completed',
      result: { ok: false, error: { code: 'TOOL_TIMEOUT' } }
    })
    expect(events.some((e) => e.type === 'run-finished')).toBe(true)
    await rt.close()
  })
})

describe('approval decision matrix (P1-4 / P2-2)', () => {
  async function suspended() {
    const cp = new MemoryCheckpointer()
    let executions = 0
    const tool = makeTool({
      requiresApproval: true,
      execute: async () => {
        executions += 1
        return okResult('ran')
      }
    })
    const rt = await createRuntime({
      plugins: [
        scripted([toolTurn(call), textTurn('done')]),
        memoryCheckpointerPlugin(cp),
        toolPlugin(tool)
      ]
    })
    const first = await collect(rt.stream({ threadId: 't1', input: 'hi' }))
    expect(first.at(-1)?.type).toBe('approval-requested')
    return { rt, cp, executions: () => executions }
  }

  test('deny never executes the tool and emits cancelled(denied)', async () => {
    const { rt, executions } = await suspended()
    const events = await collect(
      rt.resume({ threadId: 't1', approvalId: 'approval-call-1', decision: 'deny' })
    )
    expect(executions()).toBe(0)
    expect(events.some((e) => e.type === 'tool-call-cancelled' && e.reason === 'denied')).toBe(true)
    expect(events.some((e) => e.type === 'tool-call-started')).toBe(false)
    await rt.close()
  })

  test('expired approval wins over a late allow', async () => {
    const { rt, cp, executions } = await suspended()
    const state = await cp.load('t1')
    if (state !== null) {
      const approval = state.pendingApprovals[0]
      if (approval !== undefined) approval.expiresAt = Date.now() - 1
      await cp.save(state)
    }
    const events = await collect(
      rt.resume({ threadId: 't1', approvalId: 'approval-call-1', decision: 'allow' })
    )
    expect(executions()).toBe(0)
    expect(events.some((e) => e.type === 'tool-call-cancelled' && e.reason === 'expired')).toBe(
      true
    )
    await rt.close()
  })

  test('invalid input never asks for approval', async () => {
    const tool = makeTool({
      requiresApproval: true,
      validate: () => ({ ok: false, error: 'bad input' })
    })
    const rt = await runtime([scripted([toolTurn(call), textTurn('fixed')]), toolPlugin(tool)])
    const events = await collect(rt.stream({ threadId: 't1', input: 'hi' }))
    expect(events.some((e) => e.type === 'approval-requested')).toBe(false)
    expect(events.find((e) => e.type === 'tool-call-completed')).toMatchObject({
      result: { ok: false, error: { code: 'VALIDATION_FAILED' } }
    })
    await rt.close()
  })
})

describe('resume safety (P1-5)', () => {
  test('resume on a running (crashed) thread is rejected, not replayed', async () => {
    const cp = new MemoryCheckpointer()
    const state = createRunState('t1')
    state.status = 'running'
    state.pendingToolCalls = [{ call, status: 'running', attemptId: 'a1' }]
    await cp.save(state)
    const rt = await createRuntime({
      plugins: [scripted([textTurn('x')]), memoryCheckpointerPlugin(cp)]
    })
    await expect(collect(rt.resume({ threadId: 't1' }))).rejects.toThrow('thread is not resumable')
    await rt.close()
  })
})

describe('event and checkpoint contracts', () => {
  test('terminal seq is persisted before the terminal event (P2-1)', async () => {
    const cp = new MemoryCheckpointer()
    const rt = await createRuntime({
      plugins: [scripted([textTurn('hi')]), memoryCheckpointerPlugin(cp)]
    })
    const events = await collect(rt.stream({ threadId: 't1', input: 'hi' }))
    const state = await cp.load('t1')
    expect(state?.seq).toBe(events.at(-1)?.seq)
    await rt.close()
  })

  test('tool-output-delta is streamed before completion', async () => {
    const noisy = makeTool({
      execute: async (_input, ctx) => {
        ctx.emitOutput({ stream: 'stdout', delta: 'chunk' })
        return okResult('ok')
      }
    })
    const rt = await runtime([scripted([toolTurn(call), textTurn('done')]), toolPlugin(noisy)])
    const events = await collect(rt.stream({ threadId: 't1', input: 'hi' }))
    const deltaIndex = events.findIndex((e) => e.type === 'tool-output-delta')
    const completedIndex = events.findIndex((e) => e.type === 'tool-call-completed')
    expect(deltaIndex).toBeGreaterThan(-1)
    expect(deltaIndex).toBeLessThan(completedIndex)
    await rt.close()
  })

  test('checkpoint save failure surfaces CheckpointError and releases the lock', async () => {
    const broken: KernelPlugin = {
      name: 'broken-checkpointer',
      setup(ctx) {
        ctx.registerService('checkpointer', {
          save: async () => {
            throw new Error('disk full')
          },
          load: async () => null
        })
      }
    }
    const rt = await createRuntime({ plugins: [scripted([textTurn('hi')]), broken] })
    await expect(collect(rt.stream({ threadId: 't1', input: 'hi' }))).rejects.toBeInstanceOf(
      CheckpointError
    )
    await expect(collect(rt.stream({ threadId: 't1', input: 'again' }))).rejects.toBeInstanceOf(
      CheckpointError
    )
    await rt.close()
  })
})

describe('concurrency grouping', () => {
  test('consecutive concurrencySafe calls run in parallel', async () => {
    let active = 0
    let maxActive = 0
    const slow = makeTool({
      async execute() {
        active += 1
        maxActive = Math.max(maxActive, active)
        await Bun.sleep(10)
        active -= 1
        return okResult('ok')
      }
    })
    const second: ToolCall = { id: 'call-2', name: 'echo', input: {} }
    const rt = await runtime([
      scripted([toolTurn(call, second), textTurn('done')]),
      toolPlugin(slow)
    ])
    await collect(rt.stream({ threadId: 't1', input: 'hi' }))
    expect(maxActive).toBe(2)
    await rt.close()
  })
})

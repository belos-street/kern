import { describe, expect, test } from 'bun:test'
import type { ModelChunk, ModelProvider, ToolCall } from './protocol.ts'
import type { RegisteredTool } from './context.ts'
import { assertMessagePairing } from './state.ts'
import type { AgentEvent } from './events.ts'
import type { KernelPlugin } from './hooks.ts'
import { createRuntime } from './runtime.ts'
import { MemoryCheckpointer, memoryCheckpointerPlugin } from '../plugins/checkpointer-memory.ts'

const call: ToolCall = {
  id: 'call-1',
  name: 'query_weather',
  input: { city: '杭州' }
}

function fakeModel(script: Array<ModelChunk[] | Error>): KernelPlugin {
  let index = 0
  const provider: ModelProvider = {
    id: 'fake',
    async *stream(req) {
      const step = script[index]
      index += 1
      if (step instanceof Error) throw step
      for (const chunk of step ?? []) {
        if (req.signal?.aborted) throw new DOMException('aborted', 'AbortError')
        yield chunk
      }
    }
  }
  return {
    name: 'fake-model',
    setup(ctx) {
      ctx.registerService('provider', provider)
    }
  }
}

function weatherTool(execute?: RegisteredTool['execute']): KernelPlugin {
  const tool: RegisteredTool = {
    spec: {
      name: 'query_weather',
      description: 'query weather',
      jsonSchema: { type: 'object', properties: { city: { type: 'string' } } }
    },
    validate: (input) => {
      const city = (input as { city?: unknown }).city
      return typeof city === 'string'
        ? { ok: true, value: input }
        : { ok: false, error: 'city must be a string' }
    },
    timeoutMs: 1000,
    concurrencySafe: true,
    sideEffect: 'idempotent',
    execute: execute ?? (async () => ({ ok: true, content: [{ type: 'text', text: 'sunny' }] }))
  }
  return {
    name: 'weather-tool',
    setup(ctx) {
      ctx.registerTool(tool)
    }
  }
}

function observer(sink: AgentEvent[]): KernelPlugin {
  return { name: 'observer', hooks: { onEvent: (event) => sink.push(event) } }
}

async function collect(stream: AsyncGenerator<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}

const textTurn = (text: string): ModelChunk[] => [
  { type: 'text-delta', delta: text },
  { type: 'usage', usage: { inputTokens: 1, outputTokens: 2 } },
  { type: 'done', finishReason: 'stop' }
]

const toolTurn = (): ModelChunk[] => [
  { type: 'tool-call', call },
  { type: 'done', finishReason: 'tool-calls' }
]

describe('basic run', () => {
  test('streams text and finishes with required usage fields', async () => {
    const rt = await createRuntime({
      plugins: [fakeModel([textTurn('Hello')]), memoryCheckpointerPlugin()]
    })
    const events = await collect(rt.stream({ threadId: 't1', input: 'hi' }))
    const finished = events.find((e) => e.type === 'run-finished')
    expect(finished).toMatchObject({
      type: 'run-finished',
      output: 'Hello',
      finishReason: 'stop',
      usageDelta: { inputTokens: 1, outputTokens: 2 },
      runUsage: { inputTokens: 1, outputTokens: 2 },
      threadUsage: { inputTokens: 1, outputTokens: 2 }
    })
    expect(events.some((e) => e.type === 'text-delta')).toBe(true)
    await rt.close()
  })

  test('natural termination counts toward totalSteps (F-04)', async () => {
    const cp = new MemoryCheckpointer()
    const rt = await createRuntime({
      plugins: [fakeModel([textTurn('Hi')]), memoryCheckpointerPlugin(cp)]
    })
    await collect(rt.stream({ threadId: 't1', input: 'hi' }))
    const state = await cp.load('t1')
    expect(state?.totalSteps).toBe(1)
    expect(state?.runStep).toBe(1)
    await rt.close()
  })

  test('tool call dispatches, backfills, and continues to final answer', async () => {
    const cp = new MemoryCheckpointer()
    const rt = await createRuntime({
      plugins: [
        fakeModel([toolTurn(), textTurn('It is sunny')]),
        memoryCheckpointerPlugin(cp),
        weatherTool()
      ]
    })
    const events = await collect(rt.stream({ threadId: 't1', input: 'weather?' }))
    expect(events.some((e) => e.type === 'tool-call-started')).toBe(true)
    const completed = events.find((e) => e.type === 'tool-call-completed')
    expect(completed).toMatchObject({
      type: 'tool-call-completed',
      result: { ok: true }
    })
    expect(events.find((e) => e.type === 'run-finished')).toMatchObject({
      output: 'It is sunny'
    })
    const state = await cp.load('t1')
    expect(state?.totalSteps).toBe(2)
    if (state) assertMessagePairing(state)
    await rt.close()
  })
})

describe('multi-turn and thread lock', () => {
  test('second run on same thread reads prior history', async () => {
    const cp = new MemoryCheckpointer()
    const rt = await createRuntime({
      plugins: [fakeModel([textTurn('first'), textTurn('second')]), memoryCheckpointerPlugin(cp)]
    })
    await collect(rt.stream({ threadId: 't1', input: 'one' }))
    await collect(rt.stream({ threadId: 't1', input: 'two' }))
    const state = await cp.load('t1')
    const userTexts = state?.messages
      .filter((m) => m.role === 'user')
      .flatMap((m) => (m.role === 'user' ? m.content.map((c) => c.text) : []))
    expect(userTexts).toEqual(['one', 'two'])
    expect(state?.totalSteps).toBe(2)
    expect(state?.runStep).toBe(1)
    await rt.close()
  })

  test('concurrent stream on same thread throws ThreadBusyError', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const blocking: KernelPlugin = {
      name: 'blocking-model',
      setup(ctx) {
        ctx.registerService('provider', {
          id: 'fake',
          async *stream() {
            await gate
            yield { type: 'done', finishReason: 'stop' } as ModelChunk
          }
        })
      }
    }
    const rt = await createRuntime({
      plugins: [blocking, memoryCheckpointerPlugin()]
    })
    const first = rt.stream({ threadId: 't1', input: 'hi' })
    const firstNext = first.next()
    await Bun.sleep(10)
    await expect(collect(rt.stream({ threadId: 't1', input: 'hi' }))).rejects.toThrow(
      'thread is busy'
    )
    release()
    await firstNext
    await first.return(undefined)
    await rt.close()
  })
})

describe('F-03 one-way tool pairing', () => {
  test('validation failure emits completed(ok:false) without started', async () => {
    const rt = await createRuntime({
      plugins: [
        fakeModel([
          [
            { type: 'tool-call', call: { ...call, input: {} } },
            { type: 'done', finishReason: 'tool-calls' }
          ],
          textTurn('fixed')
        ]),
        memoryCheckpointerPlugin(),
        weatherTool()
      ]
    })
    const events = await collect(rt.stream({ threadId: 't1', input: 'hi' }))
    expect(events.some((e) => e.type === 'tool-call-started')).toBe(false)
    const completed = events.find((e) => e.type === 'tool-call-completed')
    expect(completed).toMatchObject({
      type: 'tool-call-completed',
      result: { ok: false, error: { code: 'VALIDATION_FAILED' } }
    })
    await rt.close()
  })
})

describe('M-01 disconnect closure', () => {
  test('consumer break synthesizes cancelled + run-aborted via onEvent', async () => {
    const observed: AgentEvent[] = []
    const cp = new MemoryCheckpointer()
    const blockingTool = weatherTool(
      (_input, ctx) =>
        new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          )
        })
    )
    const rt = await createRuntime({
      plugins: [
        fakeModel([toolTurn(), textTurn('unused')]),
        memoryCheckpointerPlugin(cp),
        blockingTool,
        observer(observed)
      ]
    })
    const stream = rt.stream({ threadId: 't1', input: 'hi' })
    for await (const event of stream) {
      if (event.type === 'tool-call-started') break
    }
    const state = await cp.load('t1')
    expect(state?.status).toBe('aborted')
    expect(state?.pendingToolCalls).toEqual([])
    if (state) assertMessagePairing(state)
    expect(observed.some((e) => e.type === 'tool-call-cancelled' && e.reason === 'aborted')).toBe(
      true
    )
    expect(observed.some((e) => e.type === 'run-aborted')).toBe(true)
    await rt.close()
  })

  test('break on first event finalizes aborted without model call', async () => {
    const cp = new MemoryCheckpointer()
    const rt = await createRuntime({
      plugins: [fakeModel([textTurn('unused')]), memoryCheckpointerPlugin(cp)]
    })
    const stream = rt.stream({ threadId: 't1', input: 'hi' })
    const first = await stream.next()
    expect(first.value?.type).toBe('run-started')
    await stream.return(undefined)
    const state = await cp.load('t1')
    expect(state?.status).toBe('aborted')
    await rt.close()
  })
})

describe('F-01 seq across suspend/resume', () => {
  test('suspension reserves seq before checkpoint; resume continues without duplication', async () => {
    const cp = new MemoryCheckpointer()
    const approvalTool: KernelPlugin = {
      name: 'approval-tool',
      setup(ctx) {
        ctx.registerTool({
          spec: { name: 'query_weather', description: 'w', jsonSchema: {} },
          validate: () => ({ ok: true, value: {} }),
          timeoutMs: 1000,
          concurrencySafe: true,
          requiresApproval: true,
          execute: async () => ({ ok: true, content: [{ type: 'text', text: 'sunny' }] })
        })
      }
    }
    const rt = await createRuntime({
      plugins: [
        fakeModel([toolTurn(), textTurn('done')]),
        memoryCheckpointerPlugin(cp),
        approvalTool
      ]
    })
    const first = await collect(rt.stream({ threadId: 't1', input: 'hi' }))
    expect(first.at(-1)?.type).toBe('approval-requested')
    const suspended = await cp.load('t1')
    expect(suspended?.status).toBe('awaiting-approval')
    expect(suspended?.seq).toBe(first.at(-1)?.seq)

    const second = await collect(
      rt.resume({ threadId: 't1', approvalId: 'approval-call-1', decision: 'allow' })
    )
    expect(second.some((e) => e.type === 'run-finished')).toBe(true)
    const seqs = [...first, ...second].map((e) => e.seq)
    expect(new Set(seqs).size).toBe(seqs.length)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
    await rt.close()
  })
})

describe('hook pipeline', () => {
  test('transformEvent rewrites same-type payload; onEvent observes final form', async () => {
    const observed: AgentEvent[] = []
    const plugin: KernelPlugin = {
      name: 'pii',
      hooks: {
        transformEvent: (e) => (e.type === 'text-delta' ? { ...e, delta: '[redacted]' } : e),
        onEvent: (e) => observed.push(e)
      }
    }
    const rt = await createRuntime({
      plugins: [fakeModel([textTurn('secret')]), memoryCheckpointerPlugin(), plugin]
    })
    const events = await collect(rt.stream({ threadId: 't1', input: 'hi' }))
    const delta = events.find((e) => e.type === 'text-delta')
    expect(delta).toMatchObject({ type: 'text-delta', delta: '[redacted]' })
    expect(observed.find((e) => e.type === 'text-delta')).toMatchObject({ delta: '[redacted]' })
    await rt.close()
  })

  test('observer hook failure is tolerated unless criticalHooks lists it', async () => {
    const tolerant: KernelPlugin = {
      name: 'tolerant',
      hooks: {
        onRunStart: () => {
          throw new Error('telemetry down')
        }
      }
    }
    const rt = await createRuntime({
      plugins: [fakeModel([textTurn('ok')]), memoryCheckpointerPlugin(), tolerant]
    })
    const events = await collect(rt.stream({ threadId: 't1', input: 'hi' }))
    expect(events.some((e) => e.type === 'run-finished')).toBe(true)
    await rt.close()

    const critical: KernelPlugin = {
      name: 'critical',
      criticalHooks: ['onRunStart'],
      hooks: {
        onRunStart: () => {
          throw new Error('fatal observer')
        }
      }
    }
    const rt2 = await createRuntime({
      plugins: [fakeModel([textTurn('ok')]), memoryCheckpointerPlugin(), critical]
    })
    await expect(collect(rt2.stream({ threadId: 't2', input: 'hi' }))).rejects.toThrow(
      'fatal observer'
    )
    await rt2.close()
  })
})

describe('abort signal', () => {
  test('upstream abort emits cancelled + run-aborted then throws', async () => {
    const controller = new AbortController()
    const rt = await createRuntime({
      plugins: [
        fakeModel([toolTurn(), textTurn('unused')]),
        memoryCheckpointerPlugin(),
        weatherTool(
          (_input, ctx) =>
            new Promise((_resolve, reject) => {
              ctx.signal.addEventListener('abort', () =>
                reject(new DOMException('aborted', 'AbortError'))
              )
            })
        )
      ]
    })
    const events: AgentEvent[] = []
    await expect(
      (async () => {
        for await (const event of rt.stream({
          threadId: 't1',
          input: 'hi',
          signal: controller.signal
        })) {
          events.push(event)
          if (event.type === 'tool-call-started') controller.abort()
        }
      })()
    ).rejects.toThrow()
    expect(events.some((e) => e.type === 'tool-call-cancelled' && e.reason === 'aborted')).toBe(
      true
    )
    expect(events.at(-1)?.type).toBe('run-aborted')
    await rt.close()
  })
})

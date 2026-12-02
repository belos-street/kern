import { describe, expect, test } from 'bun:test'
import type { ModelProvider } from '@/core/protocol.ts'
import { assertMessagePairing } from '@/core/state.ts'
import type { AgentEvent } from '@/core/events.ts'
import type { KernelPlugin } from '@/core/hooks.ts'
import { createRuntime } from '@/core/runtime.ts'
import { MemoryCheckpointer, memoryCheckpointerPlugin } from '@/plugins/checkpointer-memory.ts'
import { openaiCompatiblePlugin } from '@/plugins/model-openai.ts'
import { modelRetryPlugin } from '@/plugins/model-retry.ts'
import { replayFetch } from '@/plugins/model-replay.ts'
import { T0_FIXTURES } from './fixtures.ts'
import { weatherPlugin } from './weather-tool.ts'

function weatherRuntime(cp?: MemoryCheckpointer) {
  return createRuntime({
    plugins: [
      openaiCompatiblePlugin({
        baseURL: 'https://api.recorded',
        apiKey: 'replay',
        model: 'replay-model',
        fetchImpl: replayFetch([
          T0_FIXTURES.toolCall,
          T0_FIXTURES.finalAnswer,
          T0_FIXTURES.secondTurn
        ])
      }),
      modelRetryPlugin(),
      memoryCheckpointerPlugin(cp),
      weatherPlugin()
    ]
  })
}

async function collect(stream: AsyncGenerator<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const e of stream) events.push(e)
  return events
}

describe('T0 weather agent (recorded replay)', () => {
  test('streams text, calls query_weather, backfills, and finishes', async () => {
    const cp = new MemoryCheckpointer()
    const rt = await weatherRuntime(cp)
    const events = await collect(rt.stream({ threadId: 't0', input: '杭州天气怎么样？' }))

    expect(events.some((e) => e.type === 'text-delta')).toBe(true)
    const started = events.find((e) => e.type === 'tool-call-started')
    expect(started).toMatchObject({ type: 'tool-call-started', name: 'query_weather' })
    const completed = events.find((e) => e.type === 'tool-call-completed')
    expect(completed).toMatchObject({ type: 'tool-call-completed', result: { ok: true } })
    const finished = events.find((e) => e.type === 'run-finished')
    expect(finished).toMatchObject({ type: 'run-finished', finishReason: 'stop' })
    if (finished?.type === 'run-finished') {
      expect(finished.output).toContain('杭州今天晴')
    }
    const state = await cp.load('t0')
    expect(state?.totalSteps).toBe(2) // 工具轮 + 自然终止轮（F-04）
    if (state) assertMessagePairing(state)
    await rt.close()
  })

  test('second run on same thread reads prior history', async () => {
    const cp = new MemoryCheckpointer()
    const rt = await weatherRuntime(cp)
    await collect(rt.stream({ threadId: 't0', input: '杭州天气怎么样？' }))
    const events = await collect(rt.stream({ threadId: 't0', input: '那明天呢？' }))
    expect(events.find((e) => e.type === 'run-finished')).toMatchObject({
      type: 'run-finished'
    })
    const state = await cp.load('t0')
    const userTexts = state?.messages
      .filter((m) => m.role === 'user')
      .flatMap((m) => (m.role === 'user' ? m.content.map((c) => c.text) : []))
    expect(userTexts).toEqual(['杭州天气怎么样？', '那明天呢？'])
    expect(state?.totalSteps).toBe(3)
    expect(state?.runStep).toBe(1) // 新 run 重置 run 级计数
    await rt.close()
  })

  test('concurrent stream on same thread throws ThreadBusyError', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const blocking: KernelPlugin = {
      name: 'blocking',
      setup(ctx) {
        const provider: ModelProvider = {
          id: 'blocking',
          async *stream() {
            await gate
            yield { type: 'done', finishReason: 'stop' }
          }
        }
        ctx.registerService('provider', provider)
      }
    }
    const rt = await createRuntime({ plugins: [blocking, memoryCheckpointerPlugin()] })
    const first = rt.stream({ threadId: 't0', input: 'hi' })
    const pending = first.next()
    await Bun.sleep(10)
    await expect(collect(rt.stream({ threadId: 't0', input: 'hi' }))).rejects.toThrow(
      'thread is busy'
    )
    release()
    await pending
    await first.return(undefined)
    await rt.close()
  })

  test('disconnect closes in-flight tool pairing without span leak (M-01)', async () => {
    const observed: AgentEvent[] = []
    const cp = new MemoryCheckpointer()
    const observer: KernelPlugin = {
      name: 'observer',
      hooks: { onEvent: (e) => observed.push(e) }
    }
    const blockingWeather: KernelPlugin = {
      name: 'blocking-weather',
      setup(ctx) {
        ctx.registerTool({
          spec: { name: 'query_weather', description: 'w', jsonSchema: {} },
          validate: () => ({ ok: true, value: {} }),
          timeoutMs: 5000,
          concurrencySafe: true,
          execute: (_input, toolCtx) =>
            new Promise((_resolve, reject) => {
              toolCtx.signal.addEventListener('abort', () =>
                reject(new DOMException('aborted', 'AbortError'))
              )
            })
        })
      }
    }
    const rt = await createRuntime({
      plugins: [
        openaiCompatiblePlugin({
          baseURL: 'https://api.recorded',
          apiKey: 'replay',
          model: 'replay-model',
          fetchImpl: replayFetch([T0_FIXTURES.toolCall, T0_FIXTURES.finalAnswer])
        }),
        memoryCheckpointerPlugin(cp),
        blockingWeather,
        observer
      ]
    })
    const stream = rt.stream({ threadId: 't0', input: '杭州天气' })
    for await (const e of stream) {
      if (e.type === 'tool-call-started') break
    }
    const state = await cp.load('t0')
    expect(state?.status).toBe('aborted')
    expect(state?.pendingToolCalls).toEqual([])
    if (state) assertMessagePairing(state)
    expect(observed.some((e) => e.type === 'tool-call-cancelled' && e.reason === 'aborted')).toBe(
      true
    )
    expect(observed.some((e) => e.type === 'run-aborted')).toBe(true)
    await rt.close()
  })

  test('session continues after abort via a new run', async () => {
    const cp = new MemoryCheckpointer()
    const rt = await weatherRuntime(cp)
    const controller = new AbortController()
    const stream = rt.stream({ threadId: 't0', input: '杭州天气', signal: controller.signal })
    const first = await stream.next()
    expect(first.value?.type).toBe('run-started')
    controller.abort()
    await stream.return(undefined)
    expect((await cp.load('t0'))?.status).toBe('aborted')
    // 中断后开新 run 继续会话
    const events = await collect(rt.stream({ threadId: 't0', input: '那明天呢？' }))
    expect(events.some((e) => e.type === 'run-finished')).toBe(true)
    await rt.close()
  })
})

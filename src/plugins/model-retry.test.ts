import { describe, expect, test } from 'bun:test'
import type { ModelProvider } from '@/core/protocol.ts'
import { ProviderError } from '@/core/errors.ts'
import type { AgentEvent } from '@/core/events.ts'
import type { KernelPlugin } from '@/core/hooks.ts'
import { createRuntime } from '@/core/runtime.ts'
import { memoryCheckpointerPlugin } from './checkpointer-memory.ts'
import { modelRetryPlugin } from './model-retry.ts'

async function collect(stream: AsyncGenerator<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const e of stream) events.push(e)
  return events
}

function modelPlugin(provider: ModelProvider): KernelPlugin {
  return {
    name: 'test-model',
    setup(ctx) {
      ctx.registerService('provider', provider)
    }
  }
}

describe('model-retry AsyncGenerator onion', () => {
  test('retries zero-chunk retryable failures then succeeds', async () => {
    let calls = 0
    const provider: ModelProvider = {
      id: 'flaky',
      async *stream() {
        calls += 1
        if (calls <= 2) throw new ProviderError('rate limited', 'retryable', 429)
        yield { type: 'text-delta', delta: 'ok' }
        yield { type: 'done', finishReason: 'stop' }
      }
    }
    const rt = await createRuntime({
      plugins: [
        modelPlugin(provider),
        modelRetryPlugin({ maxAttempts: 3 }),
        memoryCheckpointerPlugin()
      ]
    })
    const events = await collect(rt.stream({ threadId: 't1', input: 'hi' }))
    expect(events.some((e) => e.type === 'run-finished')).toBe(true)
    expect(calls).toBe(3)
    await rt.close()
  })

  test('does not retry once a chunk was emitted', async () => {
    let calls = 0
    const provider: ModelProvider = {
      id: 'mid-fail',
      async *stream() {
        calls += 1
        yield { type: 'text-delta', delta: 'partial' }
        throw new ProviderError('mid-stream', 'retryable', 500)
      }
    }
    const rt = await createRuntime({
      plugins: [
        modelPlugin(provider),
        modelRetryPlugin({ maxAttempts: 3 }),
        memoryCheckpointerPlugin()
      ]
    })
    await expect(collect(rt.stream({ threadId: 't1', input: 'hi' }))).rejects.toBeInstanceOf(
      ProviderError
    )
    expect(calls).toBe(1)
    await rt.close()
  })

  test('fatal errors are not retried', async () => {
    let calls = 0
    const provider: ModelProvider = {
      id: 'fatal',
      async *stream() {
        calls += 1
        if (calls > 0) throw new ProviderError('unauthorized', 'fatal', 401)
        yield { type: 'done', finishReason: 'stop' }
      }
    }
    const rt = await createRuntime({
      plugins: [
        modelPlugin(provider),
        modelRetryPlugin({ maxAttempts: 3 }),
        memoryCheckpointerPlugin()
      ]
    })
    await expect(collect(rt.stream({ threadId: 't1', input: 'hi' }))).rejects.toBeInstanceOf(
      ProviderError
    )
    expect(calls).toBe(1)
    await rt.close()
  })
})

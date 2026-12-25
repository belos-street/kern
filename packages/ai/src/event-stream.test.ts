import { describe, expect, test } from 'bun:test'
import type { AssistantMessage, AssistantMessageEvent } from './types.ts'
import { EventStream } from './event-stream.ts'
import { createAssistantMessageEventStream } from './event-stream.ts'
import { emptyUsage } from './messages.ts'

type TestEvent = { type: 'chunk'; value: number } | { type: 'done'; total: number }

function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  return (async () => {
    const items: T[] = []
    for await (const item of iterable) items.push(item)
    return items
  })()
}

describe('EventStream', () => {
  test('replays queued events and resolves result on completion event', async () => {
    const stream = new EventStream<TestEvent, number>(
      (event) => event.type === 'done',
      (event) => (event.type === 'done' ? event.total : 0)
    )

    stream.push({ type: 'chunk', value: 1 })
    stream.push({ type: 'chunk', value: 2 })
    stream.push({ type: 'done', total: 3 })

    const events = await collect(stream)
    expect(events).toEqual([
      { type: 'chunk', value: 1 },
      { type: 'chunk', value: 2 },
      { type: 'done', total: 3 }
    ])
    expect(await stream.result()).toBe(3)
  })

  test('delivers events pushed after a consumer starts waiting', async () => {
    const stream = new EventStream<TestEvent, number>(
      (event) => event.type === 'done',
      (event) => (event.type === 'done' ? event.total : 0)
    )
    const eventsPromise = collect(stream)

    await Promise.resolve()
    stream.push({ type: 'chunk', value: 1 })
    await Promise.resolve()
    stream.push({ type: 'done', total: 1 })

    expect(await eventsPromise).toHaveLength(2)
    expect(await stream.result()).toBe(1)
  })

  test('end() stops iteration for waiting consumers', async () => {
    const stream = new EventStream<TestEvent, number>(
      (event) => event.type === 'done',
      (event) => (event.type === 'done' ? event.total : 0)
    )
    const eventsPromise = collect(stream)
    await Promise.resolve()
    stream.push({ type: 'chunk', value: 1 })
    stream.end(42)

    const events = await eventsPromise
    expect(events).toEqual([{ type: 'chunk', value: 1 }])
    expect(await stream.result()).toBe(42)
  })

  test('ignores pushes after completion', async () => {
    const stream = new EventStream<TestEvent, number>(
      (event) => event.type === 'done',
      (event) => (event.type === 'done' ? event.total : 0)
    )
    stream.push({ type: 'done', total: 1 })
    stream.push({ type: 'chunk', value: 99 })
    expect(await collect(stream)).toEqual([{ type: 'done', total: 1 }])
  })
})

describe('AssistantMessageEventStream', () => {
  function assistantMessage(): AssistantMessage {
    return {
      role: 'assistant',
      content: [{ type: 'text', text: 'hi' }],
      api: 'faux',
      provider: 'faux',
      model: 'faux-1',
      usage: emptyUsage(),
      stopReason: 'stop',
      timestamp: Date.now()
    }
  }

  test('resolves the final message and stamps durationMs', async () => {
    const stream = createAssistantMessageEventStream()
    const message = assistantMessage()
    const start: AssistantMessageEvent = { type: 'start', partial: message }
    const done: AssistantMessageEvent = { type: 'done', reason: 'stop', message }

    stream.push(start)
    stream.push(done)

    const events = await collect(stream)
    expect(events.map((event) => event.type)).toEqual(['start', 'done'])
    const result = await stream.result()
    expect(result).toBe(message)
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  test('resolves the error message on error events', async () => {
    const stream = createAssistantMessageEventStream()
    const error = assistantMessage()
    error.stopReason = 'error'
    error.errorMessage = 'boom'
    stream.push({ type: 'error', reason: 'error', error })

    const result = await stream.result()
    expect(result.errorMessage).toBe('boom')
  })
})

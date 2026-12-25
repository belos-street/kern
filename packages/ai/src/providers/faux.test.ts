import { describe, expect, test } from 'bun:test'
import type { AssistantMessageEvent } from '../types.ts'
import { fauxModel, fauxProvider } from './faux.ts'

async function collect(
  iterable: AsyncIterable<AssistantMessageEvent>
): Promise<AssistantMessageEvent[]> {
  const events: AssistantMessageEvent[] = []
  for await (const event of iterable) events.push(event)
  return events
}

describe('fauxProvider', () => {
  test('emits text deltas in chunks and finishes with done', async () => {
    const provider = fauxProvider({
      responses: [{ content: [{ type: 'text', text: 'hello world' }], chunkSize: 5 }]
    })
    const stream = provider.stream(fauxModel(), { messages: [] })
    const events = await collect(stream)

    expect(events.map((event) => event.type)).toEqual([
      'start',
      'text_start',
      'text_delta',
      'text_delta',
      'text_delta',
      'text_end',
      'done'
    ])
    const message = await stream.result()
    expect(message.content).toEqual([{ type: 'text', text: 'hello world' }])
    expect(message.stopReason).toBe('stop')
  })

  test('defaults stopReason to toolUse when content contains a tool call', async () => {
    const provider = fauxProvider({
      responses: [
        {
          content: [
            { type: 'text', text: 'checking' },
            { type: 'toolCall', id: 'call_1', name: 'read', arguments: { path: 'a.txt' } }
          ]
        }
      ]
    })
    const message = await provider.stream(fauxModel(), { messages: [] }).result()
    expect(message.stopReason).toBe('toolUse')
    expect(message.content[1]).toEqual({
      type: 'toolCall',
      id: 'call_1',
      name: 'read',
      arguments: { path: 'a.txt' }
    })
  })

  test('emits error events for scripted failures', async () => {
    const provider = fauxProvider({
      responses: [{ stopReason: 'error', errorMessage: 'scripted failure' }]
    })
    const stream = provider.stream(fauxModel(), { messages: [] })
    const events = await collect(stream)
    expect(events.map((event) => event.type)).toEqual(['error'])
    const message = await stream.result()
    expect(message.stopReason).toBe('error')
    expect(message.errorMessage).toBe('scripted failure')
  })

  test('consumes responses in order and errors when exhausted', async () => {
    const provider = fauxProvider({
      responses: [
        { content: [{ type: 'text', text: 'first' }] },
        { content: [{ type: 'text', text: 'second' }] }
      ]
    })
    const first = await provider.stream(fauxModel(), { messages: [] }).result()
    const second = await provider.stream(fauxModel(), { messages: [] }).result()
    const third = await provider.stream(fauxModel(), { messages: [] }).result()

    expect(first.content).toEqual([{ type: 'text', text: 'first' }])
    expect(second.content).toEqual([{ type: 'text', text: 'second' }])
    expect(third.stopReason).toBe('error')
    expect(third.errorMessage).toContain('no more responses')
  })
})

import { describe, expect, test } from 'bun:test'
import { createModels, openaiCompatibleModel, openaiCompatibleProvider } from '../index.ts'
import type { AssistantMessage, Context, ToolCall } from '../types.ts'

function textSseResponse(chunks: unknown[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks)
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    }
  })
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

const model = openaiCompatibleModel('m', { baseUrl: 'http://example.test/v1' })

describe('openai provider review fixes', () => {
  test('cyclic tool arguments do not throw synchronously', async () => {
    const cyclic: Record<string, unknown> = {}
    cyclic.self = cyclic
    const context: Context = {
      systemPrompt: '',
      messages: [
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'c1', name: 't', arguments: cyclic }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
          stopReason: 'toolUse',
          timestamp: 1
        },
        {
          role: 'user',
          content: [{ type: 'text', text: 'next' }],
          timestamp: 2
        }
      ],
      tools: []
    }
    const provider = openaiCompatibleProvider({
      baseUrl: 'http://example.test/v1',
      fetch: (() => {
        throw new Error('unexpected fetch')
      }) as unknown as typeof fetch
    })
    const stream = provider.stream(model, context)
    const events = []
    for await (const event of stream) events.push(event)
    expect(events.some((event) => event.type === 'error')).toBe(true)
  })

  test('Models.stream catches synchronous provider throw', async () => {
    const models = createModels([
      {
        id: 'bad',
        stream() {
          throw new Error('sync provider fail')
        }
      }
    ])
    const badModel = { ...model, provider: 'bad' }
    const stream = models.stream(badModel, { systemPrompt: '', messages: [], tools: [] })
    const events = []
    for await (const event of stream) events.push(event)
    expect(events.some((event) => event.type === 'error')).toBe(true)
  })

  test('merges split tool call name and multiple missing-index calls', async () => {
    const response = textSseResponse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  id: 'call_a',
                  type: 'function',
                  function: { name: 'get_', arguments: '{"city":' }
                },
                { id: 'call_b', type: 'function', function: { name: 'list_', arguments: '{}' } }
              ]
            }
          }
        ]
      },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, id: 'call_a', function: { name: 'weather', arguments: '"x"}' } }
              ]
            }
          }
        ]
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
    ])
    const provider = openaiCompatibleProvider({
      baseUrl: 'http://example.test/v1',
      fetch: (async () => response) as unknown as typeof fetch
    })
    const context: Context = {
      systemPrompt: '',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }], timestamp: 1 }],
      tools: []
    }
    const events = []
    for await (const event of provider.stream(model, context)) events.push(event)
    const done = events.find((event) => event.type === 'done')
    const message = done?.type === 'done' ? done.message : undefined
    const toolCalls = (message?.content ?? []).filter(
      (block): block is ToolCall => block.type === 'toolCall'
    )
    expect(toolCalls.map((call) => call.name)).toEqual(['get_weather', 'list_'])
    expect(toolCalls[0]?.arguments).toEqual({ city: 'x' })
  })

  test('convertMessages skips error/aborted assistant messages', async () => {
    let capturedBody: Record<string, unknown> | undefined
    const provider = openaiCompatibleProvider({
      baseUrl: 'http://example.test/v1',
      fetch: (async (_input: unknown, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>
        return textSseResponse([
          { choices: [{ delta: { content: 'ok' } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] }
        ])
      }) as unknown as typeof fetch
    })
    const aborted: AssistantMessage = {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: {} }],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
      stopReason: 'aborted',
      timestamp: 1
    }
    const context: Context = {
      systemPrompt: '',
      messages: [userMessage('first'), aborted, userMessage('second')],
      tools: []
    }
    for await (const _event of provider.stream(model, context)) {
      // drain
    }
    const sent = (capturedBody?.messages ?? []) as Array<{ role?: string; tool_calls?: unknown }>
    expect(sent.some((message) => message.role === 'assistant' && message.tool_calls)).toBe(false)
    expect(sent.filter((message) => message.role === 'user')).toHaveLength(2)
  })
})

function userMessage(text: string): Context['messages'][number] {
  return { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() }
}

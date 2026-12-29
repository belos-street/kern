import { describe, expect, test } from 'bun:test'
import type { AssistantMessageEvent, Context } from '../types.ts'
import {
  openaiCompatibleModel,
  openaiCompatibleProvider,
  type OpenAICompatibleConfig
} from './openai-compatible.ts'

interface CapturedRequest {
  url: string
  headers: Record<string, string>
  body: Record<string, unknown>
}

function sseResponse(chunks: unknown[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        const data = typeof chunk === 'string' ? chunk : JSON.stringify(chunk)
        controller.enqueue(encoder.encode(`data: ${data}\n\n`))
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    }
  })
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

function makeFetch(responses: Response[], captured: CapturedRequest[]): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    captured.push({
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
    })
    const next = responses.shift()
    if (!next) throw new Error('No more mock responses')
    return next
  }) as typeof fetch
}

async function collect(
  iterable: AsyncIterable<AssistantMessageEvent>
): Promise<AssistantMessageEvent[]> {
  const events: AssistantMessageEvent[] = []
  for await (const event of iterable) events.push(event)
  return events
}

function configWith(responses: Response[], captured: CapturedRequest[]): OpenAICompatibleConfig {
  return {
    baseUrl: 'http://example.test/v1',
    apiKey: 'test-key',
    fetch: makeFetch(responses, captured)
  }
}

const textContext: Context = {
  systemPrompt: 'You are terse.',
  messages: [{ role: 'user', content: 'hi', timestamp: 1 }],
  tools: [
    {
      name: 'read',
      description: 'Read a file',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' } },
        required: ['path']
      }
    }
  ]
}

describe('openaiCompatibleProvider', () => {
  test('streams text deltas and usage into normalized events', async () => {
    const captured: CapturedRequest[] = []
    const response = sseResponse([
      { choices: [{ delta: { role: 'assistant', content: 'Hel' } }] },
      { choices: [{ delta: { content: 'lo' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
      {
        choices: [],
        usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 }
      }
    ])
    const provider = openaiCompatibleProvider(configWith([response], captured))
    const model = openaiCompatibleModel('test-model', { baseUrl: 'http://example.test/v1' })

    const stream = provider.stream(model, textContext)
    const events = await collect(stream)
    const message = await stream.result()

    expect(events.map((event) => event.type)).toEqual([
      'start',
      'text_start',
      'text_delta',
      'text_delta',
      'text_end',
      'done'
    ])
    expect(message.stopReason).toBe('stop')
    expect(message.content).toEqual([{ type: 'text', text: 'Hello' }])
    expect(message.usage).toEqual({
      input: 12,
      output: 3,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15
    })
    expect(message.durationMs).toBeGreaterThanOrEqual(0)

    expect(captured).toHaveLength(1)
    const request = captured[0]!
    expect(request.url).toBe('http://example.test/v1/chat/completions')
    expect(request.headers.Authorization).toBe('Bearer test-key')
    expect(request.headers['Content-Type']).toBe('application/json')
    expect(request.body.model).toBe('test-model')
    expect(request.body.stream).toBe(true)
    expect(request.body.stream_options).toEqual({ include_usage: true })
    expect(request.body.messages).toEqual([
      { role: 'system', content: 'You are terse.' },
      { role: 'user', content: 'hi' }
    ])
    const tools = request.body.tools as Array<{ type: string; function: { name: string } }>
    expect(tools[0]?.type).toBe('function')
    expect(tools[0]?.function.name).toBe('read')
  })

  test('normalizes cached prompt tokens so input excludes cacheRead', async () => {
    const captured: CapturedRequest[] = []
    const response = sseResponse([
      { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] },
      {
        choices: [],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 5,
          total_tokens: 105,
          prompt_tokens_details: { cached_tokens: 60 }
        }
      }
    ])
    const provider = openaiCompatibleProvider(configWith([response], captured))
    const model = openaiCompatibleModel('test-model', { baseUrl: 'http://example.test/v1' })

    const message = await provider.stream(model, textContext).result()
    expect(message.usage).toEqual({
      input: 40,
      output: 5,
      cacheRead: 60,
      cacheWrite: 0,
      totalTokens: 105
    })
  })

  test('falls back to prompt_cache_hit_tokens for cached prompt tokens', async () => {
    const captured: CapturedRequest[] = []
    const response = sseResponse([
      { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] },
      {
        choices: [],
        usage: {
          prompt_tokens: 80,
          completion_tokens: 4,
          prompt_cache_hit_tokens: 50
        }
      }
    ])
    const provider = openaiCompatibleProvider(configWith([response], captured))
    const model = openaiCompatibleModel('test-model', { baseUrl: 'http://example.test/v1' })

    const message = await provider.stream(model, textContext).result()
    expect(message.usage).toEqual({
      input: 30,
      output: 4,
      cacheRead: 50,
      cacheWrite: 0,
      totalTokens: 84
    })
  })

  test('forwards reasoningEffort as reasoning_effort only when provided', async () => {
    const captured: CapturedRequest[] = []
    const response = sseResponse([
      { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }
    ])
    const provider = openaiCompatibleProvider(configWith([response], captured))
    const model = openaiCompatibleModel('test-model', { baseUrl: 'http://example.test/v1' })

    await provider.stream(model, textContext, { reasoningEffort: 'off' }).result()
    expect(captured[0]?.body.reasoning_effort).toBe('off')

    const capturedWithout: CapturedRequest[] = []
    const responseWithout = sseResponse([
      { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }
    ])
    const providerWithout = openaiCompatibleProvider(configWith([responseWithout], capturedWithout))
    await providerWithout.stream(model, textContext).result()
    expect('reasoning_effort' in (capturedWithout[0]?.body ?? {})).toBe(false)
  })

  test('assembles thinking, text and streamed tool call arguments', async () => {
    const captured: CapturedRequest[] = []
    const response = sseResponse([
      { choices: [{ delta: { reasoning_content: 'thinking' } }] },
      { choices: [{ delta: { content: 'Let me read. ' } }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_abc',
                  type: 'function',
                  function: { name: 'read', arguments: '{"pa' }
                }
              ]
            }
          }
        ]
      },
      {
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, function: { arguments: 'th":"a.txt"}' } }]
            }
          }
        ]
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
    ])
    const provider = openaiCompatibleProvider(configWith([response], captured))
    const model = openaiCompatibleModel('test-model', { baseUrl: 'http://example.test/v1' })

    const stream = provider.stream(model, textContext)
    const events = await collect(stream)
    const message = await stream.result()

    expect(events.map((event) => event.type)).toEqual([
      'start',
      'thinking_start',
      'thinking_delta',
      'thinking_end',
      'text_start',
      'text_delta',
      'text_end',
      'toolcall_start',
      'toolcall_delta',
      'toolcall_delta',
      'toolcall_end',
      'done'
    ])
    expect(message.stopReason).toBe('toolUse')
    expect(message.content).toEqual([
      { type: 'thinking', thinking: 'thinking' },
      { type: 'text', text: 'Let me read. ' },
      { type: 'toolCall', id: 'call_abc', name: 'read', arguments: { path: 'a.txt' } }
    ])
    const done = events.at(-1)
    expect(done?.type === 'done' ? done.reason : undefined).toBe('toolUse')
  })

  test('records argumentsError when streamed tool arguments are invalid JSON', async () => {
    const captured: CapturedRequest[] = []
    const response = sseResponse([
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_bad',
                  type: 'function',
                  function: { name: 'read', arguments: '{"path":' }
                }
              ]
            }
          }
        ]
      },
      { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
    ])
    const provider = openaiCompatibleProvider(configWith([response], captured))
    const message = await provider.stream(openaiCompatibleModel('m'), textContext).result()

    const block = message.content[0]
    expect(block?.type).toBe('toolCall')
    if (block?.type === 'toolCall') {
      expect(block.arguments).toEqual({})
      expect(block.argumentsError).toContain('Invalid JSON arguments')
    }
  })

  test('maps truncated length stop reason', async () => {
    const captured: CapturedRequest[] = []
    const response = sseResponse([
      { choices: [{ delta: { content: 'cut' }, finish_reason: 'length' }] }
    ])
    const provider = openaiCompatibleProvider(configWith([response], captured))
    const stream = provider.stream(openaiCompatibleModel('m'), textContext)
    const events = await collect(stream)
    const message = await stream.result()

    expect(message.stopReason).toBe('length')
    const done = events.at(-1)
    expect(done?.type === 'done' ? done.reason : undefined).toBe('length')
  })

  test('emits an error event for HTTP failures', async () => {
    const captured: CapturedRequest[] = []
    const provider = openaiCompatibleProvider(
      configWith([new Response('invalid api key', { status: 401 })], captured)
    )
    const stream = provider.stream(openaiCompatibleModel('m'), textContext)
    const events = await collect(stream)
    const message = await stream.result()

    expect(events.map((event) => event.type)).toEqual(['error'])
    expect(message.stopReason).toBe('error')
    expect(message.errorMessage).toContain('HTTP 401')
    expect(message.errorMessage).toContain('invalid api key')
  })

  test('errors when the stream ends without finish_reason', async () => {
    const captured: CapturedRequest[] = []
    const response = sseResponse([{ choices: [{ delta: { content: 'partial' } }] }])
    const provider = openaiCompatibleProvider(configWith([response], captured))
    const message = await provider.stream(openaiCompatibleModel('m'), textContext).result()
    expect(message.stopReason).toBe('error')
    expect(message.errorMessage).toContain('finish_reason')
  })

  test('aborts an in-flight request via AbortSignal', async () => {
    const controller = new AbortController()
    const hangingFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        })
      })
    }) as typeof fetch
    const provider = openaiCompatibleProvider({
      baseUrl: 'http://example.test/v1',
      apiKey: 'test-key',
      fetch: hangingFetch
    })

    const stream = provider.stream(openaiCompatibleModel('m'), textContext, {
      signal: controller.signal
    })
    const eventsPromise = collect(stream)
    controller.abort()
    const events = await eventsPromise
    const message = await stream.result()

    expect(events.map((event) => event.type)).toEqual(['error'])
    expect(message.stopReason).toBe('aborted')
    expect(message.errorMessage).toBe('Request was aborted')
  })

  test('errors immediately when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const captured: CapturedRequest[] = []
    const provider = openaiCompatibleProvider(
      configWith([sseResponse([{ choices: [{ delta: { content: 'never' } }] }])], captured)
    )
    const message = await provider
      .stream(openaiCompatibleModel('m'), textContext, {
        signal: controller.signal
      })
      .result()

    expect(message.stopReason).toBe('aborted')
    expect(captured).toHaveLength(0)
  })

  test('converts assistant tool calls and tool results for replay', async () => {
    const captured: CapturedRequest[] = []
    const response = sseResponse([
      { choices: [{ delta: { content: 'done' }, finish_reason: 'stop' }] }
    ])
    const provider = openaiCompatibleProvider(configWith([response], captured))
    const context: Context = {
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'read it' }], timestamp: 1 },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'hmm' },
            { type: 'text', text: 'Reading.' },
            { type: 'toolCall', id: 'call_1', name: 'read', arguments: { path: 'a.txt' } }
          ],
          api: 'openai-completions',
          provider: 'openai',
          model: 'm',
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 },
          stopReason: 'toolUse',
          timestamp: 2
        },
        {
          role: 'assistant',
          content: [],
          api: 'openai-completions',
          provider: 'openai',
          model: 'm',
          usage: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 1 },
          stopReason: 'error',
          errorMessage: 'previous failure',
          timestamp: 3
        },
        {
          role: 'toolResult',
          toolCallId: 'call_1',
          toolName: 'read',
          content: [{ type: 'text', text: 'file body' }],
          isError: false,
          timestamp: 4
        }
      ]
    }

    await provider.stream(openaiCompatibleModel('m'), context).result()
    expect(captured[0]?.body.messages).toEqual([
      { role: 'user', content: 'read it' },
      {
        role: 'assistant',
        content: 'Reading.',
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'read', arguments: '{"path":"a.txt"}' }
          }
        ]
      },
      { role: 'tool', tool_call_id: 'call_1', content: 'file body' }
    ])
  })
})

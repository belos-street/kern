import { describe, expect, test } from 'bun:test'
import type { ModelChunk, ModelRequest } from '@/core/protocol.ts'
import { ProviderError } from '@/core/errors.ts'
import { openaiCompatiblePlugin } from './model-openai.ts'

function sseResponse(lines: string[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(lines.join('\n') + '\n'))
      controller.close()
    }
  })
  return new Response(body, { status })
}

const req: ModelRequest = {
  model: 'test-model',
  messages: [{ role: 'user', content: [{ type: 'text', text: '杭州天气' }] }],
  tools: []
}

async function collect(stream: AsyncIterable<ModelChunk>): Promise<ModelChunk[]> {
  const chunks: ModelChunk[] = []
  for await (const c of stream) chunks.push(c)
  return chunks
}

function providerWith(lines: string[], status = 200) {
  const plugin = openaiCompatiblePlugin({
    baseURL: 'https://api.test',
    apiKey: 'k',
    model: 'test-model',
    fetchImpl: async () => sseResponse(lines, status)
  })
  let stream!: (r: ModelRequest) => AsyncIterable<ModelChunk>
  plugin.setup?.({
    registerTool: () => {},
    registerService: (_n, s) => {
      stream = (s as { stream: typeof stream }).stream
    },
    getService: () => undefined,
    config: undefined,
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
  })
  return stream
}

describe('openai-compatible SSE aggregation', () => {
  test('aggregates fragmented tool-call arguments into a complete ToolCall', async () => {
    const stream = providerWith([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"query_weather","arguments":""}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"city\\":"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"杭州\\"}"}}]}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
      'data: {"usage":{"prompt_tokens":10,"completion_tokens":5}}',
      'data: [DONE]'
    ])
    const chunks = await collect(stream(req))
    expect(chunks[0]).toMatchObject({
      type: 'tool-call-started',
      toolCallId: 'call_1',
      name: 'query_weather'
    })
    const call = chunks.find((c) => c.type === 'tool-call')
    expect(call).toMatchObject({
      type: 'tool-call',
      call: { id: 'call_1', name: 'query_weather', input: { city: '杭州' } }
    })
    expect(chunks.find((c) => c.type === 'usage')).toMatchObject({
      usage: { inputTokens: 10, outputTokens: 5 }
    })
    expect(chunks.at(-1)).toMatchObject({ type: 'done', finishReason: 'tool-calls' })
  })

  test('stop with aggregated tool-call maps to tool-calls', async () => {
    const stream = providerWith([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c","function":{"name":"f","arguments":"{}"}}]}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
      'data: [DONE]'
    ])
    const chunks = await collect(stream(req))
    expect(chunks.at(-1)).toMatchObject({ type: 'done', finishReason: 'tool-calls' })
  })

  test('streams text deltas and maps stop', async () => {
    const stream = providerWith([
      'data: {"choices":[{"delta":{"content":"你"}}]}',
      'data: {"choices":[{"delta":{"content":"好"}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
      'data: [DONE]'
    ])
    const chunks = await collect(stream(req))
    expect(chunks.filter((c) => c.type === 'text-delta').map((c) => c.delta)).toEqual(['你', '好'])
    expect(chunks.at(-1)).toMatchObject({ type: 'done', finishReason: 'stop' })
  })

  test('429 classifies as retryable, 401 as fatal', async () => {
    const retryable = providerWith([], 429)
    await expect(collect(retryable(req))).rejects.toMatchObject({ kind: 'retryable' })
    const fatal = providerWith([], 401)
    await expect(collect(fatal(req))).rejects.toMatchObject({ kind: 'fatal' })
  })

  test('truncated tool-call throws fatal under any finish reason (P1-3)', async () => {
    const stream = providerWith([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c","function":{"name":"f","arguments":"{\\"x\\":"}}]}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
      'data: [DONE]'
    ])
    await expect(collect(stream(req))).rejects.toBeInstanceOf(ProviderError)
  })

  test('length with truncated tool-call throws fatal', async () => {
    const stream = providerWith([
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c","function":{"name":"f","arguments":"{\\"x\\":"}}]}}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"length"}]}',
      'data: [DONE]'
    ])
    await expect(collect(stream(req))).rejects.toBeInstanceOf(ProviderError)
  })
})

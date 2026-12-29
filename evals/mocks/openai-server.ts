import type { MockResponseSpec, MockScenario, MockUsageSpec } from '../runner/types.ts'

export interface MockRequestLog {
  method: string
  path: string
  body: unknown
}

export interface MockServerHandle {
  baseUrl: string
  requests: MockRequestLog[]
  close(): Promise<void>
}

function usagePayload(usage: MockUsageSpec | undefined): Record<string, unknown> | undefined {
  if (!usage) return undefined
  const prompt = usage.prompt_tokens ?? 0
  const completion = usage.completion_tokens ?? 0
  const payload: Record<string, unknown> = {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: prompt + completion
  }
  if (usage.cached_tokens !== undefined) {
    payload.prompt_tokens_details = { cached_tokens: usage.cached_tokens }
  }
  return payload
}

function eventStream(chunks: Array<Record<string, unknown>>, done = true): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
      }
      if (done) controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' }
  })
}

function textResponse(spec: Extract<MockResponseSpec, { kind: 'text' }>): Response {
  const encoder = new TextEncoder()
  const chars = Array.from(spec.text)
  const chunks: Array<Record<string, unknown>> = []
  for (let index = 0; index < chars.length; index += 12) {
    chunks.push({ choices: [{ delta: { content: chars.slice(index, index + 12).join('') } }] })
  }
  chunks.push({ choices: [{ delta: {}, finish_reason: 'stop' }] })
  const usage = usagePayload(spec.usage)
  if (usage) chunks.push({ choices: [], usage })
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' }
  })
}

function toolCallResponse(spec: Extract<MockResponseSpec, { kind: 'toolCall' }>): Response {
  const chunks: Array<Record<string, unknown>> = []
  for (const [index, call] of spec.toolCalls.entries()) {
    chunks.push({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index,
                id: call.id ?? `call_mock_${index}`,
                type: 'function',
                function: { name: call.name, arguments: JSON.stringify(call.arguments) }
              }
            ]
          }
        }
      ]
    })
  }
  chunks.push({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })
  const usage = usagePayload(spec.usage)
  if (usage) chunks.push({ choices: [], usage })
  return eventStream(chunks)
}

function streamErrorResponse(spec: Extract<MockResponseSpec, { kind: 'streamError' }>): Response {
  const chunks: Array<Record<string, unknown>> = []
  if (spec.text) {
    chunks.push({ choices: [{ delta: { content: spec.text } }] })
  }
  if (spec.message) {
    chunks.push({ error: { message: spec.message } })
  }
  return eventStream(chunks, false)
}

function respondWith(scenario: MockScenario, requestIndex: number): Response {
  let spec: MockResponseSpec | undefined
  if (requestIndex < scenario.responses.length) {
    spec = scenario.responses[requestIndex]
  } else if (scenario.onExhausted === 'repeatLast') {
    spec = scenario.responses[scenario.responses.length - 1]
  }
  if (!spec) {
    return new Response(JSON.stringify({ error: { message: 'mock responses exhausted' } }), {
      status: 500,
      headers: { 'content-type': 'application/json' }
    })
  }
  switch (spec.kind) {
    case 'text':
      return textResponse(spec)
    case 'toolCall':
      return toolCallResponse(spec)
    case 'httpError': {
      const body =
        spec.body ?? JSON.stringify({ error: { message: `mock HTTP ${spec.status ?? 500}` } })
      return new Response(body, {
        status: spec.status ?? 500,
        headers: { 'content-type': 'application/json' }
      })
    }
    case 'streamError':
      return streamErrorResponse(spec)
  }
}

/** 本地 OpenAI-compatible mock SSE server，用于确定性 runner 链路与 reliability 任务。 */
export function startMockOpenAIServer(scenario: MockScenario): MockServerHandle {
  const requests: MockRequestLog[] = []
  let requestCount = 0

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url)
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        return new Response(
          JSON.stringify({ object: 'list', data: [{ id: 'mock-model', object: 'model' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        let body: unknown = undefined
        try {
          body = await req.json()
        } catch {
          body = undefined
        }
        requests.push({ method: req.method, path: url.pathname, body })
        const index = requestCount
        requestCount += 1
        return respondWith(scenario, index)
      }
      return new Response(JSON.stringify({ error: { message: 'not found' } }), {
        status: 404,
        headers: { 'content-type': 'application/json' }
      })
    }
  })

  const port = server.port
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    async close(): Promise<void> {
      await server.stop(true)
    }
  }
}

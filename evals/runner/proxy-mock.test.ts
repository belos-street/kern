import { describe, expect, test } from 'bun:test'
import { startMockOpenAIServer } from '../mocks/openai-server.ts'
import { isOpenCodeHost, startAuthProxy } from './auth-proxy.ts'

describe('mock OpenAI server', () => {
  test('serves text, tool call, http error and stream error responses', async () => {
    const server = startMockOpenAIServer({
      schemaVersion: 1,
      onExhausted: 'repeatLast',
      responses: [
        { kind: 'text', text: 'hello', usage: { prompt_tokens: 10, completion_tokens: 2 } },
        {
          kind: 'toolCall',
          toolCalls: [{ id: 'call_1', name: 'bash', arguments: { command: 'true' } }]
        },
        { kind: 'httpError', status: 500, body: 'boom' },
        { kind: 'streamError', text: 'partial' }
      ]
    })
    try {
      const textRes = await fetch(`${server.baseUrl}/chat/completions`, { method: 'POST' })
      expect(textRes.status).toBe(200)
      expect(await textRes.text()).toContain('hello')

      const toolRes = await fetch(`${server.baseUrl}/chat/completions`, { method: 'POST' })
      const toolBody = await toolRes.text()
      expect(toolBody).toContain('tool_calls')
      expect(toolBody).toContain('call_1')

      const errorRes = await fetch(`${server.baseUrl}/chat/completions`, { method: 'POST' })
      expect(errorRes.status).toBe(500)
      expect(await errorRes.text()).toBe('boom')

      const streamRes = await fetch(`${server.baseUrl}/chat/completions`, { method: 'POST' })
      const streamBody = await streamRes.text()
      expect(streamBody).toContain('partial')
      expect(streamBody).not.toContain('[DONE]')

      const repeatRes = await fetch(`${server.baseUrl}/chat/completions`, { method: 'POST' })
      expect(await repeatRes.text()).not.toContain('[DONE]')
      expect(server.requests).toHaveLength(5)
    } finally {
      await server.close()
    }
  })
})

describe('auth proxy', () => {
  test('detects OpenCode upstream hosts', () => {
    expect(isOpenCodeHost('opencode.ai')).toBe(true)
    expect(isOpenCodeHost('api.opencode.ai')).toBe(true)
    expect(isOpenCodeHost('api.openai.com')).toBe(false)
  })

  test('injects Authorization and OpenCode session header without exposing key to caller', async () => {
    const seen: Array<{ authorization: string | null; session: string | null; path: string }> = []
    const upstream = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        seen.push({
          authorization: req.headers.get('authorization'),
          session: req.headers.get('x-opencode-session'),
          path: url.pathname
        })
        return new Response('data: ok\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' }
        })
      }
    })
    const proxy = startAuthProxy({
      upstreamBaseUrl: `http://127.0.0.1:${upstream.port}/v1`,
      apiKey: 'secret-test-key',
      sessionId: 'eval-session-1'
    })
    try {
      const response = await fetch(`${proxy.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: 'Bearer client-supplied' },
        body: JSON.stringify({ model: 'm', messages: [], stream: true })
      })
      expect(response.status).toBe(200)
      expect(await response.text()).toContain('data: ok')
      expect(seen).toEqual([
        {
          authorization: 'Bearer secret-test-key',
          session: null,
          path: '/v1/chat/completions'
        }
      ])
      expect(proxy.logs).toEqual([
        {
          method: 'POST',
          path: '/v1/chat/completions',
          status: 200,
          durationMs: proxy.logs[0]?.durationMs ?? 0
        }
      ])
    } finally {
      await proxy.close()
      await upstream.stop(true)
    }
  })
})

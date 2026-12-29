import { randomUUID } from 'node:crypto'

export interface ProxyRequestLog {
  method: string
  path: string
  status: number
  durationMs: number
}

export interface AuthProxyOptions {
  upstreamBaseUrl: string
  apiKey?: string
  sessionId?: string
}

export interface AuthProxyHandle {
  /** CLI 使用的 baseUrl，固定以 /v1 结尾（指向本地代理）。 */
  baseUrl: string
  logs: ProxyRequestLog[]
  close(): Promise<void>
}

export function isOpenCodeHost(hostname: string): boolean {
  return hostname === 'opencode.ai' || hostname.endsWith('.opencode.ai')
}

/**
 * 本地 auth-injecting proxy：真实 API Key 只存在于 runner/代理内存，
 * 绝不传入 CLI 子进程 env / 命令行，也不写入请求日志。
 */
export function startAuthProxy(options: AuthProxyOptions): AuthProxyHandle {
  const upstream = new URL(options.upstreamBaseUrl)
  const logs: ProxyRequestLog[] = []
  const sessionId = options.sessionId ?? randomUUID()
  const openCodeHost = isOpenCodeHost(upstream.hostname)

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req: Request): Promise<Response> {
      const startedAt = performance.now()
      const url = new URL(req.url)
      const suffix =
        url.pathname === '/v1'
          ? ''
          : url.pathname.startsWith('/v1/')
            ? url.pathname.slice(3)
            : url.pathname
      const target = new URL(upstream.href)
      target.pathname = `${upstream.pathname.replace(/\/+$/, '')}${suffix}`
      target.search = url.search

      const headers = new Headers(req.headers)
      headers.delete('host')
      headers.delete('authorization')
      headers.delete('content-length')
      if (options.apiKey) headers.set('authorization', `Bearer ${options.apiKey}`)
      if (openCodeHost) headers.set('x-opencode-session', sessionId)

      const method = req.method
      const logPath = url.pathname
      try {
        const body = method === 'GET' || method === 'HEAD' ? undefined : await req.arrayBuffer()
        const response = await fetch(target, {
          method,
          headers,
          ...(body !== undefined ? { body } : {}),
          signal: req.signal
        })
        logs.push({
          method,
          path: logPath,
          status: response.status,
          durationMs: Math.round(performance.now() - startedAt)
        })
        const responseHeaders = new Headers(response.headers)
        responseHeaders.delete('content-encoding')
        responseHeaders.delete('content-length')
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: responseHeaders
        })
      } catch {
        const status = req.signal.aborted ? 499 : 502
        logs.push({
          method,
          path: logPath,
          status,
          durationMs: Math.round(performance.now() - startedAt)
        })
        return new Response(
          JSON.stringify({ error: { message: 'eval auth proxy upstream request failed' } }),
          { status: status === 499 ? 502 : status, headers: { 'content-type': 'application/json' } }
        )
      }
    }
  })

  const port = server.port
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    logs,
    async close(): Promise<void> {
      await server.stop(true)
    }
  }
}

import type { AgentTool } from '@kern/agent'
import { htmlToText } from './html-to-text.ts'

export interface WebFetchParams {
  url: string
}

const MAX_CHARS = 30_000
const MAX_RAW_BYTES = 512 * 1024
const TIMEOUT_MS = 15_000

function isTextualContentType(contentType: string): boolean {
  if (contentType === '') return true
  if (contentType.startsWith('text/')) return true
  return (
    contentType.includes('json') ||
    contentType.includes('xml') ||
    contentType.includes('javascript') ||
    contentType.includes('yaml') ||
    contentType.includes('x-www-form-urlencoded')
  )
}

async function readResponseLimited(
  response: Response,
  maxBytes: number
): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: '', truncated: false }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const chunks: string[] = []
  let bytes = 0
  let truncated = false
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      if (bytes + value.byteLength > maxBytes) {
        const remaining = maxBytes - bytes
        if (remaining > 0) {
          chunks.push(decoder.decode(value.subarray(0, remaining), { stream: true }))
          bytes = maxBytes
        }
        truncated = true
        await reader.cancel().catch(() => {})
        break
      }
      bytes += value.byteLength
      chunks.push(decoder.decode(value, { stream: true }))
    }
    chunks.push(decoder.decode())
  } finally {
    reader.releaseLock()
  }
  return { text: chunks.join(''), truncated }
}

export function createWebFetchTool(): AgentTool<WebFetchParams> {
  return {
    name: 'web_fetch',
    label: 'Web Fetch',
    description:
      'Fetch an http/https URL and return readable text. Minimal HTML to text conversion; JS-rendered pages are not supported.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'http or https URL to fetch' }
      },
      required: ['url']
    },
    async execute(_toolCallId, params, signal) {
      let target: URL
      try {
        target = new URL(params.url)
      } catch {
        throw new Error(`Invalid URL: ${params.url}`)
      }
      if (target.protocol !== 'http:' && target.protocol !== 'https:') {
        throw new Error(`Only http/https URLs are supported: ${params.url}`)
      }
      if (signal?.aborted) throw new Error('Operation aborted')

      const controller = new AbortController()
      const onAbort = (): void => controller.abort()
      signal?.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
      try {
        const response = await fetch(target, {
          signal: controller.signal,
          headers: { 'user-agent': 'kern-web-fetch' }
        })
        if (!response.ok) {
          throw new Error(`HTTP ${response.status} ${response.statusText}`)
        }
        const contentType = response.headers.get('content-type') ?? ''
        if (!isTextualContentType(contentType.toLowerCase())) {
          throw new Error(`Unsupported content type: ${contentType}`)
        }
        const read = await readResponseLimited(response, MAX_RAW_BYTES)
        const raw = read.text
        const isHtml = contentType.includes('html') || /^\s*</.test(raw)
        const converted = isHtml ? htmlToText(raw) : raw.trim()
        const truncated = read.truncated || converted.length > MAX_CHARS
        const text =
          converted.length > MAX_CHARS
            ? `${converted.slice(0, MAX_CHARS)}\n[TRUNCATED at ${MAX_CHARS} chars]`
            : converted
        return {
          content: [{ type: 'text', text: text === '' ? '(empty response)' : text }],
          details: {
            url: response.url || target.href,
            status: response.status,
            contentType,
            truncated
          }
        }
      } catch (error) {
        if (controller.signal.aborted) {
          throw new Error(
            signal?.aborted ? 'Operation aborted' : `Request timed out after ${TIMEOUT_MS}ms`,
            { cause: error }
          )
        }
        throw new Error(error instanceof Error ? error.message : String(error), { cause: error })
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }
    }
  }
}

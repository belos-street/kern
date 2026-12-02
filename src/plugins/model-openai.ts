import type {
  FinishReason,
  Message,
  ModelChunk,
  ModelProvider,
  ModelRequest,
  ToolCall,
  ToolSpec,
  Usage
} from '@/core/protocol.ts'
import { ProviderError } from '@/core/errors.ts'
import type { KernelPlugin } from '@/core/hooks.ts'

export interface OpenAIConfig {
  baseURL: string
  apiKey: string
  model: string
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>
}

interface OpenAIDelta {
  content?: string | null
  reasoning_content?: string | null
  tool_calls?: Array<{
    index: number
    id?: string
    function?: { name?: string; arguments?: string }
  }>
}

interface OpenAIChunk {
  choices?: Array<{ delta?: OpenAIDelta; finish_reason?: string | null }>
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    prompt_tokens_details?: { cached_tokens?: number }
  }
}

/** tool-call 分片聚合器：按 index 累积 arguments，聚合完成后产出完整 ToolCall。 */
class ToolCallAggregator {
  private readonly entries = new Map<
    number,
    { id: string; name: string; args: string; started: boolean }
  >()

  push(deltas: NonNullable<OpenAIDelta['tool_calls']>): ModelChunk[] {
    const events: ModelChunk[] = []
    for (const d of deltas) {
      let entry = this.entries.get(d.index)
      if (entry === undefined) {
        entry = { id: '', name: '', args: '', started: false }
        this.entries.set(d.index, entry)
      }
      if (d.id) entry.id = d.id
      if (d.function?.name && !entry.name) entry.name = d.function.name
      if (d.function?.arguments) entry.args += d.function.arguments
      if (!entry.started && entry.id && entry.name) {
        entry.started = true
        events.push({ type: 'tool-call-started', toolCallId: entry.id, name: entry.name })
      }
    }
    return events
  }

  done(): { calls: ToolCall[]; complete: boolean } {
    let complete = true
    const calls: ToolCall[] = []
    for (const e of this.entries.values()) {
      try {
        calls.push({ id: e.id, name: e.name, input: e.args ? JSON.parse(e.args) : {} })
      } catch {
        complete = false
      }
    }
    return { calls, complete }
  }
}

function resolveFinishReason(raw: string, calls: ToolCall[]): FinishReason {
  if (raw === 'error') throw new ProviderError('model returned error finish reason', 'fatal')
  if (raw === 'tool_calls') return 'tool-calls'
  if (raw === 'length') return 'length'
  if (raw === 'content_filter') return 'content-filter'
  return calls.length > 0 ? 'tool-calls' : 'stop'
}

async function classifyHttpError(res: Response): Promise<ProviderError> {
  const text = await res.text().catch(() => '')
  if (res.status === 429 || res.status >= 500) {
    return new ProviderError(`upstream ${res.status}: ${text}`, 'retryable', res.status)
  }
  if (res.status === 400 && /context|token|length/i.test(text)) {
    return new ProviderError(`context overflow: ${text}`, 'context-overflow', res.status)
  }
  return new ProviderError(`upstream ${res.status}: ${text}`, 'fatal', res.status)
}

async function* sseLines(body: ReadableStream<Uint8Array> | null): AsyncGenerator<string> {
  if (body === null) return
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let idx = buffer.indexOf('\n')
    while (idx >= 0) {
      const line = buffer.slice(0, idx).trim()
      buffer = buffer.slice(idx + 1)
      if (line.startsWith('data:')) yield line.slice(5).trim()
      idx = buffer.indexOf('\n')
    }
  }
}

function toOpenAIMessages(messages: Message[]): unknown[] {
  return messages.map((m) => {
    switch (m.role) {
      case 'system':
        return { role: 'system', content: m.content }
      case 'user':
        return { role: 'user', content: m.content.map((c) => c.text).join('') }
      case 'assistant': {
        const text = m.content
          .filter((c) => c.type === 'text')
          .map((c) => c.text)
          .join('')
        const toolCalls = m.content
          .filter((c) => c.type === 'tool-use')
          .map((c) => ({
            id: c.call.id,
            type: 'function',
            function: { name: c.call.name, arguments: JSON.stringify(c.call.input) }
          }))
        return {
          role: 'assistant',
          content: text || null,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {})
        }
      }
      case 'tool':
        return {
          role: 'tool',
          tool_call_id: m.toolCallId,
          content: m.content.map((c) => c.text).join('')
        }
    }
  })
}

function toOpenAITools(tools: ToolSpec[]): unknown[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.jsonSchema }
  }))
}

function toUsage(u: NonNullable<OpenAIChunk['usage']>): Usage {
  const cached = u.prompt_tokens_details?.cached_tokens
  return {
    inputTokens: u.prompt_tokens ?? 0,
    outputTokens: u.completion_tokens ?? 0,
    ...(cached ? { cachedInputTokens: cached } : {})
  }
}

async function* streamOpenAI(req: ModelRequest, config: OpenAIConfig): AsyncGenerator<ModelChunk> {
  const doFetch = config.fetchImpl ?? fetch
  const res = await doFetch(`${config.baseURL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`
    },
    body: JSON.stringify({
      model: req.model,
      messages: toOpenAIMessages(req.messages),
      tools: req.tools.length > 0 ? toOpenAITools(req.tools) : undefined,
      stream: true,
      stream_options: { include_usage: true },
      temperature: req.temperature,
      max_tokens: req.maxTokens
    }),
    signal: req.signal
  })
  if (!res.ok) throw await classifyHttpError(res)

  const aggregator = new ToolCallAggregator()
  let usage: Usage | undefined
  let lastFinish = 'stop'
  for await (const data of sseLines(res.body)) {
    if (data === '[DONE]') break
    const chunk = JSON.parse(data) as OpenAIChunk
    const choice = chunk.choices?.[0]
    if (choice?.finish_reason) lastFinish = choice.finish_reason
    const delta = choice?.delta
    if (delta?.content) yield { type: 'text-delta', delta: delta.content }
    if (delta?.reasoning_content) {
      yield { type: 'reasoning-delta', delta: delta.reasoning_content }
    }
    if (delta?.tool_calls) {
      for (const ev of aggregator.push(delta.tool_calls)) yield ev
    }
    if (chunk.usage) usage = toUsage(chunk.usage)
  }

  const { calls, complete } = aggregator.done()
  // 任一 finishReason 下聚合不完整都不得静默丢调用（P1-3）
  if (!complete) throw new ProviderError('truncated tool call arguments', 'fatal')
  for (const call of calls) yield { type: 'tool-call', call }
  if (usage) yield { type: 'usage', usage }
  yield { type: 'done', finishReason: resolveFinishReason(lastFinish, calls) }
}

/** openai-compatible Provider 插件；注册保留服务名 provider。 */
export function openaiCompatiblePlugin(config: OpenAIConfig): KernelPlugin {
  const provider: ModelProvider = {
    id: config.model,
    stream: (req) => streamOpenAI(req, config)
  }
  return {
    name: 'model-openai',
    setup(ctx) {
      ctx.registerService('provider', provider)
    }
  }
}

/**
 * OpenAI-compatible Provider：把 /chat/completions 的 SSE 流翻译成 AssistantMessageEvent。
 * 一个适配器覆盖 OpenAI、DeepSeek、GLM、OpenRouter、Ollama 等兼容端点。
 */

import type { AssistantMessageEventStream } from '../event-stream.ts'
import { createAssistantMessageEventStream } from '../event-stream.ts'
import { createErrorStream, emptyUsage } from '../messages.ts'
import type { Provider } from '../models.ts'
import type {
  AssistantMessage,
  Context,
  Model,
  StreamOptions,
  TextContent,
  Tool,
  ToolCall,
  Usage
} from '../types.ts'

export const OPENAI_COMPLETIONS_API = 'openai-completions'

const DEFAULT_BASE_URL = 'https://api.openai.com/v1'

export interface OpenAICompatibleConfig {
  /** Provider id，默认 "openai"。 */
  id?: string
  baseUrl?: string
  apiKey?: string
  headers?: Record<string, string>
  /** 测试注入用，默认使用全局 fetch。 */
  fetch?: typeof fetch
}

export function openaiCompatibleModel(
  id: string,
  config: OpenAICompatibleConfig = {},
  overrides: Partial<Pick<Model, 'name' | 'contextWindow' | 'maxTokens' | 'reasoning'>> = {}
): Model {
  return {
    id,
    name: overrides.name ?? id,
    api: OPENAI_COMPLETIONS_API,
    provider: config.id ?? 'openai',
    baseUrl: config.baseUrl ?? '',
    reasoning: overrides.reasoning ?? false,
    contextWindow: overrides.contextWindow ?? 128_000,
    maxTokens: overrides.maxTokens ?? 16_384
  }
}

export function openaiCompatibleProvider(config: OpenAICompatibleConfig = {}): Provider {
  return {
    id: config.id ?? 'openai',
    stream(model, context, options) {
      try {
        return streamOpenAICompletions(config, model, context, options)
      } catch (error) {
        const aborted = options?.signal?.aborted === true
        const message = aborted
          ? 'Request was aborted'
          : error instanceof Error
            ? error.message
            : String(error)
        return createErrorStream(model, message, aborted ? 'aborted' : 'error')
      }
    }
  }
}

interface ChatToolCallDelta {
  index?: number
  id?: string
  type?: string
  function?: { name?: string; arguments?: string }
}

interface ChatDelta {
  content?: string | null
  reasoning_content?: string | null
  reasoning?: string | null
  tool_calls?: ChatToolCallDelta[]
}

interface ChatChunk {
  choices?: Array<{ delta?: ChatDelta; finish_reason?: string | null }>
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
    prompt_tokens_details?: { cached_tokens?: number }
    /** DeepSeek 等网关的非标准缓存命中字段兜底。 */
    prompt_cache_hit_tokens?: number
  } | null
  error?: { message?: string }
}

interface ChatToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content?: string | null
  tool_calls?: ChatToolCall[]
  tool_call_id?: string
}

function textOf(content: string | TextContent[]): string {
  return typeof content === 'string' ? content : content.map((block) => block.text).join('\n')
}

function convertMessages(context: Context): ChatMessage[] {
  const messages: ChatMessage[] = []
  if (context.systemPrompt) messages.push({ role: 'system', content: context.systemPrompt })

  for (const message of context.messages) {
    switch (message.role) {
      case 'system':
        if (message.content !== '') messages.push({ role: 'system', content: message.content })
        break
      case 'user':
        messages.push({ role: 'user', content: textOf(message.content) })
        break
      case 'assistant': {
        if (message.stopReason === 'error' || message.stopReason === 'aborted') break
        const text = message.content
          .filter((block): block is TextContent => block.type === 'text')
          .map((block) => block.text)
          .join('')
        const toolCalls = message.content.filter(
          (block): block is ToolCall => block.type === 'toolCall'
        )
        // 错误/中止消息与只含 thinking 的消息没有可回放内容，跳过。
        if (text === '' && toolCalls.length === 0) break
        const chat: ChatMessage = { role: 'assistant', content: text === '' ? null : text }
        if (toolCalls.length > 0) {
          chat.tool_calls = toolCalls.map((call) => ({
            id: call.id,
            type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.arguments) }
          }))
        }
        messages.push(chat)
        break
      }
      case 'toolResult':
        messages.push({
          role: 'tool',
          tool_call_id: message.toolCallId,
          content: message.content.map((block) => block.text).join('\n')
        })
        break
    }
  }

  return messages
}

function convertTools(
  tools: Tool[] | undefined
):
  | Array<{ type: 'function'; function: { name: string; description: string; parameters: object } }>
  | undefined {
  if (!tools || tools.length === 0) return undefined
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters
    }
  }))
}

function mapStopReason(
  reason: string
): { stopReason: 'stop' | 'length' | 'toolUse' } | { stopReason: 'error'; errorMessage: string } {
  switch (reason) {
    case 'stop':
      return { stopReason: 'stop' }
    case 'length':
      return { stopReason: 'length' }
    case 'tool_calls':
    case 'function_call':
      return { stopReason: 'toolUse' }
    case 'content_filter':
      return { stopReason: 'error', errorMessage: 'Provider finish_reason: content_filter' }
    default:
      return { stopReason: 'error', errorMessage: `Provider finish_reason: ${reason}` }
  }
}

function parseToolArguments(
  text: string
): { ok: true; arguments: Record<string, unknown> } | { ok: false; error: string } {
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'arguments must be a JSON object' }
    }
    return { ok: true, arguments: parsed as Record<string, unknown> }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

interface ToolStreamState {
  contentIndex: number
  toolIndex: number
  id: string
  name: string
  argumentsText: string
}

function streamOpenAICompletions(
  config: OpenAICompatibleConfig,
  model: Model,
  context: Context,
  options?: StreamOptions
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream()
  const output: AssistantMessage = {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: emptyUsage(),
    stopReason: 'stop',
    timestamp: Date.now()
  }

  const apiKey = options?.apiKey ?? config.apiKey ?? process.env.OPENAI_API_KEY
  const baseUrl = (
    config.baseUrl ||
    model.baseUrl ||
    process.env.OPENAI_BASE_URL ||
    DEFAULT_BASE_URL
  ).replace(/\/+$/, '')
  const fetchImpl = config.fetch ?? fetch

  const requestBody: Record<string, unknown> = {
    model: model.id,
    messages: convertMessages(context),
    stream: true,
    stream_options: { include_usage: true }
  }
  const tools = convertTools(context.tools)
  if (tools) requestBody.tools = tools
  if (options?.maxTokens !== undefined) requestBody.max_tokens = options.maxTokens
  if (options?.temperature !== undefined) requestBody.temperature = options.temperature
  if (options?.reasoningEffort !== undefined) requestBody.reasoning_effort = options.reasoningEffort

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...config.headers
  }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`

  void (async () => {
    let currentTextIndex: number | null = null
    let currentThinkingIndex: number | null = null
    const toolStates = new Map<number, ToolStreamState>()
    const idToIndex = new Map<string, number>()
    let nextFallbackIndex = 0
    let lastToolIndex: number | null = null

    const closeText = (): void => {
      if (currentTextIndex === null) return
      const block = output.content[currentTextIndex]
      if (block?.type === 'text') {
        stream.push({
          type: 'text_end',
          contentIndex: currentTextIndex,
          content: block.text,
          partial: output
        })
      }
      currentTextIndex = null
    }

    const closeThinking = (): void => {
      if (currentThinkingIndex === null) return
      const block = output.content[currentThinkingIndex]
      if (block?.type === 'thinking') {
        stream.push({
          type: 'thinking_end',
          contentIndex: currentThinkingIndex,
          content: block.thinking,
          partial: output
        })
      }
      currentThinkingIndex = null
    }

    try {
      if (options?.signal?.aborted) throw new Error('Request was aborted')

      const response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(requestBody),
        signal: options?.signal
      })

      if (!response.ok) {
        const errorText = await response.text().catch(() => '')
        const suffix = errorText ? `: ${errorText.slice(0, 2000)}` : ''
        throw new Error(`OpenAI-compatible API error (HTTP ${response.status})${suffix}`)
      }
      if (!response.body) throw new Error('OpenAI-compatible API returned an empty response body')

      stream.push({ type: 'start', partial: output })

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let finishReason: string | null = null
      let usage: Usage | null = null
      let finished = false

      const handleChunk = (chunk: ChatChunk): void => {
        if (chunk.error) {
          throw new Error(
            `Provider stream error: ${chunk.error.message ?? JSON.stringify(chunk.error)}`
          )
        }

        if (chunk.usage) {
          const prompt = chunk.usage.prompt_tokens ?? 0
          const completion = chunk.usage.completion_tokens ?? 0
          const cacheRead =
            chunk.usage.prompt_tokens_details?.cached_tokens ??
            chunk.usage.prompt_cache_hit_tokens ??
            0
          // OpenAI-compatible 的 prompt_tokens 已包含缓存命中，input 需扣除缓存部分。
          const input = Math.max(0, prompt - cacheRead)
          usage = {
            input,
            output: completion,
            cacheRead,
            cacheWrite: 0,
            totalTokens: input + completion + cacheRead
          }
        }

        const choice = chunk.choices?.[0]
        if (!choice) return
        if (choice.finish_reason) finishReason = choice.finish_reason
        const delta = choice.delta
        if (!delta) return

        const thinkingDelta = delta.reasoning_content ?? delta.reasoning
        if (thinkingDelta) {
          closeText()
          if (currentThinkingIndex === null) {
            const contentIndex = output.content.length
            output.content.push({ type: 'thinking', thinking: '' })
            currentThinkingIndex = contentIndex
            stream.push({ type: 'thinking_start', contentIndex, partial: output })
          }
          const block = output.content[currentThinkingIndex]
          if (block?.type === 'thinking') {
            block.thinking += thinkingDelta
            stream.push({
              type: 'thinking_delta',
              contentIndex: currentThinkingIndex,
              delta: thinkingDelta,
              partial: output
            })
          }
        }

        if (typeof delta.content === 'string' && delta.content !== '') {
          closeThinking()
          if (currentTextIndex === null) {
            const contentIndex = output.content.length
            output.content.push({ type: 'text', text: '' })
            currentTextIndex = contentIndex
            stream.push({ type: 'text_start', contentIndex, partial: output })
          }
          const block = output.content[currentTextIndex]
          if (block?.type === 'text') {
            block.text += delta.content
            stream.push({
              type: 'text_delta',
              contentIndex: currentTextIndex,
              delta: delta.content,
              partial: output
            })
          }
        }

        if (delta.tool_calls && delta.tool_calls.length > 0) {
          closeThinking()
          closeText()
          for (const part of delta.tool_calls) {
            let toolIndex: number
            if (typeof part.index === 'number') {
              toolIndex = part.index
            } else if (part.id && idToIndex.has(part.id)) {
              toolIndex = idToIndex.get(part.id)!
            } else if (part.id || part.function?.name) {
              toolIndex = nextFallbackIndex
              nextFallbackIndex += 1
            } else if (lastToolIndex !== null) {
              toolIndex = lastToolIndex
            } else {
              toolIndex = nextFallbackIndex
              nextFallbackIndex += 1
            }
            if (part.id && !idToIndex.has(part.id)) idToIndex.set(part.id, toolIndex)
            nextFallbackIndex = Math.max(nextFallbackIndex, toolIndex + 1)
            lastToolIndex = toolIndex
            let state = toolStates.get(toolIndex)
            if (!state) {
              const contentIndex = output.content.length
              const id = part.id ?? `call_${toolIndex}`
              const name = part.function?.name ?? ''
              output.content.push({ type: 'toolCall', id, name, arguments: {} })
              state = { contentIndex, toolIndex, id, name, argumentsText: '' }
              toolStates.set(toolIndex, state)
              stream.push({ type: 'toolcall_start', contentIndex, partial: output })
            } else {
              const block = output.content[state.contentIndex]
              if (block?.type === 'toolCall') {
                if (part.id && state.id.startsWith('call_') && part.id !== state.id) {
                  state.id = part.id
                  block.id = part.id
                }
                const namePart = part.function?.name
                if (typeof namePart === 'string' && namePart !== '') {
                  if (state.name === '') state.name = namePart
                  else if (namePart === state.name || namePart.startsWith(state.name)) {
                    state.name = namePart
                  } else {
                    state.name += namePart
                  }
                  block.name = state.name
                }
              }
            }

            const argsDelta = part.function?.arguments
            if (typeof argsDelta === 'string' && argsDelta !== '') {
              state.argumentsText += argsDelta
              const block = output.content[state.contentIndex]
              if (block?.type === 'toolCall') {
                const parsed = parseToolArguments(state.argumentsText)
                if (parsed.ok) block.arguments = parsed.arguments
              }
              stream.push({
                type: 'toolcall_delta',
                contentIndex: state.contentIndex,
                delta: argsDelta,
                partial: output
              })
            }
          }
        }
      }

      const processLine = (rawLine: string): boolean => {
        const line = rawLine.trim()
        if (!line || line.startsWith(':') || !line.startsWith('data:')) return false
        const data = line.slice(5).trim()
        if (!data) return false
        if (data === '[DONE]') return true
        let chunk: ChatChunk
        try {
          chunk = JSON.parse(data) as ChatChunk
        } catch {
          throw new Error(`Invalid SSE JSON chunk: ${data.slice(0, 200)}`)
        }
        handleChunk(chunk)
        return false
      }

      try {
        while (!finished) {
          const { value, done: readDone } = await reader.read()
          if (readDone) break
          buffer += decoder.decode(value, { stream: true })
          let newlineIndex = buffer.indexOf('\n')
          while (newlineIndex !== -1) {
            const line = buffer.slice(0, newlineIndex)
            buffer = buffer.slice(newlineIndex + 1)
            if (processLine(line)) {
              finished = true
              break
            }
            newlineIndex = buffer.indexOf('\n')
          }
        }
        if (!finished && buffer.trim() !== '') processLine(buffer)
      } finally {
        await reader.cancel().catch(() => {})
      }

      if (finishReason === null) {
        throw new Error('Stream ended without finish_reason')
      }

      closeThinking()
      closeText()

      const orderedToolStates = [...toolStates.values()].sort(
        (left, right) => left.toolIndex - right.toolIndex
      )
      for (const state of orderedToolStates) {
        const block = output.content[state.contentIndex]
        if (block?.type !== 'toolCall') continue
        if (state.argumentsText.trim() === '') {
          block.arguments = {}
        } else {
          const parsed = parseToolArguments(state.argumentsText)
          if (parsed.ok) {
            block.arguments = parsed.arguments
          } else {
            block.arguments = {}
            block.argumentsError = `Invalid JSON arguments: ${state.argumentsText.slice(0, 500)} (${parsed.error})`
          }
        }
        stream.push({
          type: 'toolcall_end',
          contentIndex: state.contentIndex,
          toolCall: block,
          partial: output
        })
      }

      const mapped = mapStopReason(finishReason)
      if (mapped.stopReason === 'error') {
        output.stopReason = 'error'
        output.errorMessage = mapped.errorMessage
        stream.push({ type: 'error', reason: 'error', error: output })
        return
      }

      if (usage) output.usage = usage
      const hasToolCalls = output.content.some((block) => block.type === 'toolCall')
      const finalReason =
        hasToolCalls && mapped.stopReason === 'stop' ? 'toolUse' : mapped.stopReason
      output.stopReason = finalReason
      stream.push({ type: 'done', reason: finalReason, message: output })
    } catch (error) {
      const aborted =
        options?.signal?.aborted === true || (error instanceof Error && error.name === 'AbortError')
      const message = aborted
        ? 'Request was aborted'
        : error instanceof Error
          ? error.message
          : String(error)
      output.errorMessage = message
      if (aborted) {
        output.stopReason = 'aborted'
        stream.push({ type: 'error', reason: 'aborted', error: output })
      } else {
        output.stopReason = 'error'
        stream.push({ type: 'error', reason: 'error', error: output })
      }
    }
  })()

  return stream
}

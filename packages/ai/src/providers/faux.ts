/**
 * Faux Provider：测试用脚本化模型。
 * 按顺序消费预设响应，逐块流式发出标准 AssistantMessageEvent，不触网。
 */

import {
  createAssistantMessageEventStream,
  type AssistantMessageEventStream
} from '../event-stream.ts'
import { emptyUsage } from '../messages.ts'
import type { Provider } from '../models.ts'
import type {
  AssistantMessage,
  Context,
  Model,
  StreamOptions,
  TextContent,
  ThinkingContent,
  ToolCall,
  Usage
} from '../types.ts'

export interface FauxResponse {
  content?: (TextContent | ThinkingContent | ToolCall)[]
  stopReason?: 'stop' | 'length' | 'toolUse' | 'error' | 'aborted'
  errorMessage?: string
  usage?: Partial<Usage>
  /** 在发出 start 后等待指定毫秒再继续，用于测试 abort / steering 时序。 */
  delayMs?: number
  /** 文本 / thinking 的流式分片大小，默认 4 个字符。 */
  chunkSize?: number
}

export interface FauxProviderOptions {
  id?: string
  responses: FauxResponse[] | ((model: Model, context: Context) => FauxResponse)
  onRequest?: (model: Model, context: Context) => void
}

export function fauxModel(id = 'faux-1', providerId = 'faux', api = 'faux'): Model {
  return {
    id,
    name: id,
    api,
    provider: providerId,
    baseUrl: '',
    reasoning: false,
    contextWindow: 128_000,
    maxTokens: 4096
  }
}

export function fauxProvider(options: FauxProviderOptions): Provider {
  let index = 0
  return {
    id: options.id ?? 'faux',
    stream(model, context, streamOptions) {
      options.onRequest?.(model, context)
      const response =
        typeof options.responses === 'function'
          ? options.responses(model, context)
          : (options.responses[index++] ?? {
              stopReason: 'error' as const,
              errorMessage: 'faux provider: no more responses'
            })
      return createFauxStream(model, response, streamOptions)
    }
  }
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Request was aborted'))
      return
    }
    function cleanup(): void {
      signal?.removeEventListener('abort', onAbort)
    }
    function onAbort(): void {
      clearTimeout(timer)
      cleanup()
      reject(new Error('Request was aborted'))
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function createFauxStream(
  model: Model,
  response: FauxResponse,
  options?: StreamOptions
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream()
  const content = response.content ?? []
  const hasToolCalls = content.some((block) => block.type === 'toolCall')
  const stopReason =
    response.stopReason === 'length'
      ? 'length'
      : response.stopReason === 'toolUse' || hasToolCalls
        ? 'toolUse'
        : 'stop'

  const output: AssistantMessage = {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { ...emptyUsage(), ...response.usage },
    stopReason,
    errorMessage: response.errorMessage,
    timestamp: Date.now()
  }

  void (async () => {
    try {
      if (response.stopReason === 'error' || response.stopReason === 'aborted') {
        const reason = response.stopReason
        output.content = structuredClone(content)
        output.stopReason = reason
        output.errorMessage =
          response.errorMessage ?? (reason === 'aborted' ? 'Request was aborted' : 'Faux error')
        if (reason === 'aborted') {
          stream.push({ type: 'error', reason: 'aborted', error: output })
        } else {
          stream.push({ type: 'error', reason: 'error', error: output })
        }
        return
      }

      stream.push({ type: 'start', partial: output })

      if (response.delayMs !== undefined && response.delayMs > 0) {
        await abortableSleep(response.delayMs, options?.signal)
      }

      const chunkSize = response.chunkSize ?? 4

      for (const source of content) {
        if (source.type === 'text') {
          output.content.push({ type: 'text', text: '' })
          const contentIndex = output.content.length - 1
          stream.push({ type: 'text_start', contentIndex, partial: output })
          for (let offset = 0; offset < source.text.length; offset += chunkSize) {
            const delta = source.text.slice(offset, offset + chunkSize)
            const block = output.content[contentIndex]
            if (block?.type === 'text') block.text += delta
            stream.push({ type: 'text_delta', contentIndex, delta, partial: output })
          }
          const block = output.content[contentIndex]
          stream.push({
            type: 'text_end',
            contentIndex,
            content: block?.type === 'text' ? block.text : '',
            partial: output
          })
        } else if (source.type === 'thinking') {
          output.content.push({ type: 'thinking', thinking: '' })
          const contentIndex = output.content.length - 1
          stream.push({ type: 'thinking_start', contentIndex, partial: output })
          for (let offset = 0; offset < source.thinking.length; offset += chunkSize) {
            const delta = source.thinking.slice(offset, offset + chunkSize)
            const block = output.content[contentIndex]
            if (block?.type === 'thinking') block.thinking += delta
            stream.push({ type: 'thinking_delta', contentIndex, delta, partial: output })
          }
          const block = output.content[contentIndex]
          stream.push({
            type: 'thinking_end',
            contentIndex,
            content: block?.type === 'thinking' ? block.thinking : '',
            partial: output
          })
        } else {
          const toolCall: ToolCall = {
            type: 'toolCall',
            id: source.id,
            name: source.name,
            arguments: structuredClone(source.arguments)
          }
          output.content.push(toolCall)
          const contentIndex = output.content.length - 1
          stream.push({ type: 'toolcall_start', contentIndex, partial: output })
          const argumentsText = JSON.stringify(toolCall.arguments)
          stream.push({
            type: 'toolcall_delta',
            contentIndex,
            delta: argumentsText,
            partial: output
          })
          stream.push({ type: 'toolcall_end', contentIndex, toolCall, partial: output })
        }
      }

      stream.push({ type: 'done', reason: stopReason, message: output })
    } catch (error) {
      const aborted = options?.signal?.aborted === true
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

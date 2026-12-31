/**
 * 低层 Agent Loop：只认识 AgentMessage / AgentContext / AgentLoopConfig。
 * 在调用模型前才把 AgentMessage[] 转成 LLM 的 Message[]。
 * 对齐 PI 的 runAgentLoop：turn 循环、steer / followUp 队列；工具执行细节见 tool-execution.ts。
 */

import {
  EventStream,
  emptyUsage,
  type AssistantMessage,
  type Context,
  type ToolResultMessage
} from '@kern/ai'
import { executeToolCalls, failToolCallsFromTruncatedMessage } from './tool-execution.ts'
import type {
  AgentContext,
  AgentEvent,
  AgentEventSink,
  AgentLoopConfig,
  AgentMessage,
  AgentToolCall,
  StreamFn
} from './types.ts'

/** 启动一次带新 prompt 的 Agent Loop，返回 AgentEvent 事件流。 */
function createFailureMessage(
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  error: unknown
): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: config.model.api,
    provider: config.model.provider,
    model: config.model.id,
    usage: emptyUsage(),
    stopReason: signal?.aborted ? 'aborted' : 'error',
    errorMessage: error instanceof Error ? error.message : String(error),
    timestamp: Date.now()
  }
}

function pushFailureEvents(
  stream: EventStream<AgentEvent, AgentMessage[]>,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  error: unknown,
  baseMessages: AgentMessage[]
): AgentMessage[] {
  const failure = createFailureMessage(config, signal, error)
  stream.push({ type: 'message_start', message: { ...failure, content: [] } })
  stream.push({ type: 'message_end', message: failure })
  stream.push({ type: 'turn_end', message: failure, toolResults: [] })
  const messages = [...baseMessages, failure]
  stream.push({ type: 'agent_end', messages })
  return messages
}

export function agentLoop(
  prompts: AgentMessage[],
  context: AgentContext,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  streamFn: StreamFn
): EventStream<AgentEvent, AgentMessage[]> {
  const stream = createAgentStream()
  const produced: AgentMessage[] = []
  void runAgentLoop(
    prompts,
    context,
    config,
    (event) => {
      if (event.type === 'message_end') produced.push(event.message)
      stream.push(event)
    },
    signal,
    streamFn
  )
    .then((messages) => {
      stream.end(messages)
      return messages
    })
    .catch((error: unknown) => {
      const base = produced.length > 0 ? produced : [...prompts]
      const messages = pushFailureEvents(stream, config, signal, error, base)
      stream.end(messages)
      return messages
    })
  return stream
}

/** 从现有上下文继续（用于重试 / 恢复），末尾必须能转成 user 或 toolResult。 */
export function agentLoopContinue(
  context: AgentContext,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  streamFn: StreamFn
): EventStream<AgentEvent, AgentMessage[]> {
  if (context.messages.length === 0) {
    throw new Error('Cannot continue: no messages in context')
  }
  if (context.messages[context.messages.length - 1]?.role === 'assistant') {
    throw new Error('Cannot continue from message role: assistant')
  }

  const stream = createAgentStream()
  const produced: AgentMessage[] = []
  void runAgentLoopContinue(
    context,
    config,
    (event) => {
      if (event.type === 'message_end') produced.push(event.message)
      stream.push(event)
    },
    signal,
    streamFn
  )
    .then((messages) => {
      stream.end(messages)
      return messages
    })
    .catch((error: unknown) => {
      const messages = pushFailureEvents(stream, config, signal, error, produced)
      stream.end(messages)
      return messages
    })
  return stream
}

export async function runAgentLoop(
  prompts: AgentMessage[],
  context: AgentContext,
  config: AgentLoopConfig,
  emit: AgentEventSink,
  signal: AbortSignal | undefined,
  streamFn: StreamFn
): Promise<AgentMessage[]> {
  const newMessages: AgentMessage[] = [...prompts]
  const currentContext: AgentContext = {
    ...context,
    messages: [...context.messages, ...prompts]
  }

  await emit({ type: 'agent_start' })
  await emit({ type: 'turn_start' })
  for (const message of prompts) {
    await emit({ type: 'message_start', message })
    await emit({ type: 'message_end', message })
  }

  await runLoop(currentContext, newMessages, config, signal, emit, streamFn)
  return newMessages
}

export async function runAgentLoopContinue(
  context: AgentContext,
  config: AgentLoopConfig,
  emit: AgentEventSink,
  signal: AbortSignal | undefined,
  streamFn: StreamFn
): Promise<AgentMessage[]> {
  if (context.messages.length === 0) {
    throw new Error('Cannot continue: no messages in context')
  }
  if (context.messages[context.messages.length - 1]?.role === 'assistant') {
    throw new Error('Cannot continue from message role: assistant')
  }

  const newMessages: AgentMessage[] = []
  const currentContext: AgentContext = {
    ...context,
    messages: [...context.messages],
    tools: [...context.tools]
  }

  await emit({ type: 'agent_start' })
  await emit({ type: 'turn_start' })

  await runLoop(currentContext, newMessages, config, signal, emit, streamFn)
  return newMessages
}

function createAgentStream(): EventStream<AgentEvent, AgentMessage[]> {
  return new EventStream<AgentEvent, AgentMessage[]>(
    (event) => event.type === 'agent_end',
    (event) => (event.type === 'agent_end' ? event.messages : [])
  )
}

function snapshotAssistantMessage(message: AssistantMessage): AssistantMessage {
  return {
    ...message,
    content: message.content.map((block) =>
      block.type === 'toolCall' ? { ...block, arguments: { ...block.arguments } } : { ...block }
    )
  }
}

/**
 * 主循环：
 * 内层处理「工具调用 / steer 队列」，外层处理「followUp 队列」。
 */
async function runLoop(
  initialContext: AgentContext,
  newMessages: AgentMessage[],
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: AgentEventSink,
  streamFn: StreamFn
): Promise<void> {
  const currentContext = initialContext
  let pendingMessages: AgentMessage[] = (await config.getSteeringMessages?.()) ?? []
  let turnStarted = true
  let abortedAfterTools = false

  while (true) {
    let hasMoreToolCalls = true

    while (hasMoreToolCalls || pendingMessages.length > 0) {
      if (!turnStarted) {
        await emit({ type: 'turn_start' })
        turnStarted = true
      }

      for (const message of pendingMessages) {
        await emit({ type: 'message_start', message })
        await emit({ type: 'message_end', message })
        currentContext.messages.push(message)
        newMessages.push(message)
      }
      pendingMessages = []

      const message = await streamAssistantResponse(currentContext, config, signal, emit, streamFn)
      newMessages.push(message)

      if (message.stopReason === 'error' || message.stopReason === 'aborted') {
        await emit({ type: 'turn_end', message, toolResults: [] })
        await emit({ type: 'agent_end', messages: newMessages })
        return
      }

      const toolCalls = message.content.filter(
        (block): block is AgentToolCall => block.type === 'toolCall'
      )
      const toolResults: ToolResultMessage[] = []
      hasMoreToolCalls = false

      if (toolCalls.length > 0) {
        // 输出被 token 上限截断时，工具参数可能不完整，全部判失败让模型重发。
        const batch =
          message.stopReason === 'length'
            ? await failToolCallsFromTruncatedMessage(toolCalls, emit)
            : await executeToolCalls(currentContext, message, config, signal, emit)
        toolResults.push(...batch.messages)
        hasMoreToolCalls = !batch.terminate
        for (const result of toolResults) {
          currentContext.messages.push(result)
          newMessages.push(result)
        }
      }

      await emit({ type: 'turn_end', message, toolResults })
      if (signal?.aborted) {
        abortedAfterTools = true
        break
      }
      pendingMessages = (await config.getSteeringMessages?.()) ?? []
      turnStarted = false
    }

    if (abortedAfterTools) break
    const followUpMessages = (await config.getFollowUpMessages?.()) ?? []
    if (followUpMessages.length > 0) {
      pendingMessages = followUpMessages
      continue
    }
    break
  }

  await emit({ type: 'agent_end', messages: newMessages })
}

/** 把一条模型响应流式转成 AgentEvent，并返回最终消息。 */
async function streamAssistantResponse(
  context: AgentContext,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: AgentEventSink,
  streamFn: StreamFn
): Promise<AssistantMessage> {
  let messages = context.messages
  if (config.transformContext) {
    messages = await config.transformContext(messages, signal)
  }
  const llmMessages = await config.convertToLlm(messages)
  // 快照本次请求的上下文，避免 Provider 持有的引用随后续消息追加而变化。
  const llmContext: Context = {
    systemPrompt: context.systemPrompt,
    messages: llmMessages.slice(),
    tools: context.tools.slice()
  }

  const resolvedApiKey =
    (config.getApiKey ? await config.getApiKey(config.model.provider) : undefined) ?? undefined
  const response = await streamFn(config.model, llmContext, { signal, apiKey: resolvedApiKey })

  let partialMessage: AssistantMessage | null = null
  let addedPartial = false

  for await (const event of response) {
    switch (event.type) {
      case 'start':
        partialMessage = event.partial
        context.messages.push(partialMessage)
        addedPartial = true
        await emit({ type: 'message_start', message: snapshotAssistantMessage(partialMessage) })
        break

      case 'text_start':
      case 'text_delta':
      case 'text_end':
      case 'thinking_start':
      case 'thinking_delta':
      case 'thinking_end':
      case 'toolcall_start':
      case 'toolcall_delta':
      case 'toolcall_end':
        if (partialMessage) {
          partialMessage = event.partial
          context.messages[context.messages.length - 1] = partialMessage
          await emit({
            type: 'message_update',
            assistantMessageEvent: event,
            message: snapshotAssistantMessage(partialMessage)
          })
        }
        break

      case 'done':
      case 'error': {
        const finalMessage = event.type === 'done' ? event.message : event.error
        if (addedPartial) {
          context.messages[context.messages.length - 1] = finalMessage
        } else {
          context.messages.push(finalMessage)
        }
        if (!addedPartial) {
          await emit({ type: 'message_start', message: snapshotAssistantMessage(finalMessage) })
        }
        await emit({ type: 'message_end', message: snapshotAssistantMessage(finalMessage) })
        return finalMessage
      }
    }
  }

  const finalMessage = await response.result()
  if (addedPartial) {
    context.messages[context.messages.length - 1] = finalMessage
  } else {
    context.messages.push(finalMessage)
    await emit({ type: 'message_start', message: snapshotAssistantMessage(finalMessage) })
  }
  await emit({ type: 'message_end', message: snapshotAssistantMessage(finalMessage) })
  return finalMessage
}

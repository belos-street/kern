/**
 * 低层 Agent Loop：只认识 AgentMessage / AgentContext / AgentLoopConfig。
 * 在调用模型前才把 AgentMessage[] 转成 LLM 的 Message[]。
 * 对齐 PI 的 runAgentLoop：turn 循环、steer / followUp 队列、并行 / 串行工具执行。
 */

import {
  EventStream,
  validateToolArguments,
  type AssistantMessage,
  type Context,
  type TextContent,
  type ToolResultMessage
} from '@kern/ai'
import type {
  AgentContext,
  AgentEvent,
  AgentLoopConfig,
  AgentMessage,
  AgentTool,
  AgentToolCall,
  AgentToolCallOutcome,
  AgentToolResult,
  StreamFn
} from './types.ts'

export type AgentEventSink = (event: AgentEvent) => Promise<void> | void

/** 启动一次带新 prompt 的 Agent Loop，返回 AgentEvent 事件流。 */
export function agentLoop(
  prompts: AgentMessage[],
  context: AgentContext,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  streamFn: StreamFn
): EventStream<AgentEvent, AgentMessage[]> {
  const stream = createAgentStream()
  void runAgentLoop(
    prompts,
    context,
    config,
    (event) => {
      stream.push(event)
    },
    signal,
    streamFn
  ).then((messages) => {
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
  void runAgentLoopContinue(
    context,
    config,
    (event) => {
      stream.push(event)
    },
    signal,
    streamFn
  ).then((messages) => {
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
  const currentContext: AgentContext = { ...context }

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
      pendingMessages = (await config.getSteeringMessages?.()) ?? []
      turnStarted = false
    }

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
        await emit({ type: 'message_start', message: { ...partialMessage } })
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
            message: { ...partialMessage }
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
          await emit({ type: 'message_start', message: { ...finalMessage } })
        }
        await emit({ type: 'message_end', message: finalMessage })
        return finalMessage
      }
    }
  }

  const finalMessage = await response.result()
  if (addedPartial) {
    context.messages[context.messages.length - 1] = finalMessage
  } else {
    context.messages.push(finalMessage)
    await emit({ type: 'message_start', message: { ...finalMessage } })
  }
  await emit({ type: 'message_end', message: finalMessage })
  return finalMessage
}

interface ExecutedToolCallBatch {
  messages: ToolResultMessage[]
  terminate: boolean
}

interface PreparedToolCall {
  kind: 'prepared'
  toolCall: AgentToolCall
  tool: AgentTool
  args: Record<string, unknown>
}

interface ImmediateToolCallOutcome {
  kind: 'immediate'
  result: AgentToolResult
  isError: boolean
}

interface ExecutedToolOutcome {
  result: AgentToolResult
  isError: boolean
  durationMs: number
}

async function executeToolCalls(
  currentContext: AgentContext,
  assistantMessage: AssistantMessage,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: AgentEventSink
): Promise<ExecutedToolCallBatch> {
  const toolCalls = assistantMessage.content.filter(
    (block): block is AgentToolCall => block.type === 'toolCall'
  )
  const hasSequentialToolCall = toolCalls.some(
    (toolCall) =>
      currentContext.tools.find((tool) => tool.name === toolCall.name)?.executionMode ===
      'sequential'
  )
  if (config.toolExecution === 'sequential' || hasSequentialToolCall) {
    return executeToolCallsSequential(
      currentContext,
      assistantMessage,
      toolCalls,
      config,
      signal,
      emit
    )
  }
  return executeToolCallsParallel(currentContext, assistantMessage, toolCalls, config, signal, emit)
}

async function executeToolCallsSequential(
  currentContext: AgentContext,
  assistantMessage: AssistantMessage,
  toolCalls: AgentToolCall[],
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: AgentEventSink
): Promise<ExecutedToolCallBatch> {
  const finalizedCalls: AgentToolCallOutcome[] = []
  const messages: ToolResultMessage[] = []

  for (const toolCall of toolCalls) {
    await emitToolExecutionStart(toolCall, emit)
    const preparation = await prepareToolCall(
      currentContext,
      assistantMessage,
      toolCall,
      config,
      signal
    )

    let finalized: AgentToolCallOutcome
    if (preparation.kind === 'immediate') {
      finalized = { toolCall, result: preparation.result, isError: preparation.isError }
    } else {
      const updates = createUpdateEmitter(toolCall, emit)
      const executed = await executePreparedToolCall(preparation, signal, updates.emitUpdate)
      await updates.flush()
      finalized = await finalizeExecutedToolCall(
        currentContext,
        assistantMessage,
        preparation,
        executed,
        config,
        signal
      )
    }

    await emitToolExecutionEnd(finalized, emit)
    const toolResultMessage = createToolResultMessage(finalized)
    await emitMessage(toolResultMessage, emit)
    finalizedCalls.push(finalized)
    messages.push(toolResultMessage)
  }

  return { messages, terminate: shouldTerminateToolBatch(finalizedCalls) }
}

async function executeToolCallsParallel(
  currentContext: AgentContext,
  assistantMessage: AssistantMessage,
  toolCalls: AgentToolCall[],
  config: AgentLoopConfig,
  signal: AbortSignal | undefined,
  emit: AgentEventSink
): Promise<ExecutedToolCallBatch> {
  const entries: Array<AgentToolCallOutcome | (() => Promise<AgentToolCallOutcome>)> = []

  for (const toolCall of toolCalls) {
    await emitToolExecutionStart(toolCall, emit)
    const preparation = await prepareToolCall(
      currentContext,
      assistantMessage,
      toolCall,
      config,
      signal
    )

    if (preparation.kind === 'immediate') {
      const finalized: AgentToolCallOutcome = {
        toolCall,
        result: preparation.result,
        isError: preparation.isError
      }
      await emitToolExecutionEnd(finalized, emit)
      entries.push(finalized)
      continue
    }

    entries.push(async () => {
      if (signal?.aborted) {
        const finalized: AgentToolCallOutcome = {
          toolCall,
          result: createErrorToolResult('Operation aborted'),
          isError: true
        }
        await emitToolExecutionEnd(finalized, emit)
        return finalized
      }
      const updates = createUpdateEmitter(toolCall, emit)
      const executed = await executePreparedToolCall(preparation, signal, updates.emitUpdate)
      await updates.flush()
      const finalized = await finalizeExecutedToolCall(
        currentContext,
        assistantMessage,
        preparation,
        executed,
        config,
        signal
      )
      await emitToolExecutionEnd(finalized, emit)
      return finalized
    })
  }

  // 执行并发，但结果消息仍按助手消息里的工具调用顺序落盘。
  const orderedFinalized = await Promise.all(
    entries.map((entry) => (typeof entry === 'function' ? entry() : Promise.resolve(entry)))
  )

  const messages: ToolResultMessage[] = []
  for (const finalized of orderedFinalized) {
    const toolResultMessage = createToolResultMessage(finalized)
    await emitMessage(toolResultMessage, emit)
    messages.push(toolResultMessage)
  }

  return { messages, terminate: shouldTerminateToolBatch(orderedFinalized) }
}

/** 助手响应被 token 上限截断时，所有工具调用都不执行，直接回填错误。 */
async function failToolCallsFromTruncatedMessage(
  toolCalls: AgentToolCall[],
  emit: AgentEventSink
): Promise<ExecutedToolCallBatch> {
  const messages: ToolResultMessage[] = []
  for (const toolCall of toolCalls) {
    await emitToolExecutionStart(toolCall, emit)
    const finalized: AgentToolCallOutcome = {
      toolCall,
      result: createErrorToolResult(
        `Tool call "${toolCall.name}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.`
      ),
      isError: true
    }
    await emitToolExecutionEnd(finalized, emit)
    const toolResultMessage = createToolResultMessage(finalized)
    await emitMessage(toolResultMessage, emit)
    messages.push(toolResultMessage)
  }
  return { messages, terminate: false }
}

function createUpdateEmitter(
  toolCall: AgentToolCall,
  emit: AgentEventSink
): { emitUpdate: (partialResult: AgentToolResult) => void; flush: () => Promise<void> } {
  const queued: AgentToolResult[] = []
  let draining: Promise<void> | undefined

  const drain = async (): Promise<void> => {
    while (queued.length > 0) {
      const partialResult = queued.shift()!
      await emit({
        type: 'tool_execution_update',
        toolCallId: toolCall.id,
        toolName: toolCall.name,
        args: toolCall.arguments,
        partialResult
      })
    }
  }

  return {
    emitUpdate(partialResult) {
      queued.push(partialResult)
      if (!draining) {
        draining = drain().finally(() => {
          draining = undefined
        })
      }
    },
    flush: () => draining ?? Promise.resolve()
  }
}

async function prepareToolCall(
  currentContext: AgentContext,
  assistantMessage: AssistantMessage,
  toolCall: AgentToolCall,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined
): Promise<PreparedToolCall | ImmediateToolCallOutcome> {
  if (signal?.aborted) {
    return { kind: 'immediate', result: createErrorToolResult('Operation aborted'), isError: true }
  }

  const tool = currentContext.tools.find((candidate) => candidate.name === toolCall.name)
  if (!tool) {
    return {
      kind: 'immediate',
      result: createErrorToolResult(`Tool ${toolCall.name} not found`),
      isError: true
    }
  }

  try {
    const args = validateToolArguments<Record<string, unknown>>(tool, toolCall)
    if (config.beforeToolCall) {
      const beforeResult = await config.beforeToolCall(
        { assistantMessage, toolCall, args, context: currentContext },
        signal
      )
      if (signal?.aborted) {
        return {
          kind: 'immediate',
          result: createErrorToolResult('Operation aborted'),
          isError: true
        }
      }
      if (beforeResult?.block) {
        const result = createErrorToolResult(beforeResult.reason || 'Tool execution was blocked')
        if (beforeResult.terminate === true) result.terminate = true
        return { kind: 'immediate', result, isError: true }
      }
    }
    return { kind: 'prepared', toolCall, tool, args }
  } catch (error) {
    return {
      kind: 'immediate',
      result: createErrorToolResult(error instanceof Error ? error.message : String(error)),
      isError: true
    }
  }
}

async function executePreparedToolCall(
  preparation: PreparedToolCall,
  signal: AbortSignal | undefined,
  emitUpdate: (partialResult: AgentToolResult) => void
): Promise<ExecutedToolOutcome> {
  const startedAt = performance.now()
  try {
    const result = await preparation.tool.execute(
      preparation.toolCall.id,
      preparation.args,
      signal,
      emitUpdate
    )
    return {
      result,
      isError: result.isError === true,
      durationMs: Math.round(performance.now() - startedAt)
    }
  } catch (error) {
    return {
      result: createErrorToolResult(error instanceof Error ? error.message : String(error)),
      isError: true,
      durationMs: Math.round(performance.now() - startedAt)
    }
  }
}

async function finalizeExecutedToolCall(
  currentContext: AgentContext,
  assistantMessage: AssistantMessage,
  preparation: PreparedToolCall,
  executed: ExecutedToolOutcome,
  config: AgentLoopConfig,
  signal: AbortSignal | undefined
): Promise<AgentToolCallOutcome> {
  let result = executed.result
  let isError = executed.isError

  if (config.afterToolCall) {
    const override = await config.afterToolCall(
      {
        assistantMessage,
        toolCall: preparation.toolCall,
        args: preparation.args,
        result,
        isError,
        context: currentContext
      },
      signal
    )
    if (override) {
      result = {
        ...result,
        ...(override.content !== undefined ? { content: override.content } : {}),
        ...(override.details !== undefined ? { details: override.details } : {}),
        ...(override.isError !== undefined ? { isError: override.isError } : {}),
        ...(override.terminate !== undefined ? { terminate: override.terminate } : {})
      }
      if (override.isError !== undefined) isError = override.isError
    }
  }

  return { toolCall: preparation.toolCall, result, isError, durationMs: executed.durationMs }
}

function createErrorToolResult(message: string): AgentToolResult {
  const content: TextContent[] = [{ type: 'text', text: message }]
  return { content, details: undefined, isError: true }
}

function createToolResultMessage(finalized: AgentToolCallOutcome): ToolResultMessage {
  return {
    role: 'toolResult',
    toolCallId: finalized.toolCall.id,
    toolName: finalized.toolCall.name,
    content: finalized.result.content,
    details: finalized.result.details,
    isError: finalized.isError,
    timestamp: Date.now()
  }
}

function shouldTerminateToolBatch(finalizedCalls: AgentToolCallOutcome[]): boolean {
  return (
    finalizedCalls.length > 0 &&
    finalizedCalls.every((finalized) => finalized.result.terminate === true)
  )
}

function emitToolExecutionStart(
  toolCall: AgentToolCall,
  emit: AgentEventSink
): Promise<void> | void {
  return emit({
    type: 'tool_execution_start',
    toolCallId: toolCall.id,
    toolName: toolCall.name,
    args: toolCall.arguments
  })
}

function emitToolExecutionEnd(
  finalized: AgentToolCallOutcome,
  emit: AgentEventSink
): Promise<void> | void {
  return emit({
    type: 'tool_execution_end',
    toolCallId: finalized.toolCall.id,
    toolName: finalized.toolCall.name,
    result: finalized.result,
    isError: finalized.isError,
    durationMs: finalized.durationMs
  })
}

async function emitMessage(message: AgentMessage, emit: AgentEventSink): Promise<void> {
  await emit({ type: 'message_start', message })
  await emit({ type: 'message_end', message })
}

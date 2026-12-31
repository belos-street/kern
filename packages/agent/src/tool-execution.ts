/**
 * Agent Loop 的工具执行子系统：工具调用预检、参数校验、before / after hooks、
 * 并行 / 串行调度、截断回退与 toolResult 消息构造。
 * 仅供 agent-loop 内部使用，不从包入口导出。
 */

import {
  validateToolArguments,
  type AssistantMessage,
  type TextContent,
  type ToolResultMessage
} from '@kern/ai'
import type {
  AgentContext,
  AgentEventSink,
  AgentLoopConfig,
  AgentMessage,
  AgentTool,
  AgentToolCall,
  AgentToolCallOutcome,
  AgentToolResult
} from './types.ts'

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

export async function executeToolCalls(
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
export async function failToolCallsFromTruncatedMessage(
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
    try {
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
    } catch {
      // afterToolCall 是扩展钩子，抛错时保留原始工具结果，保证每个 toolCall 都有配对的 toolResult。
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

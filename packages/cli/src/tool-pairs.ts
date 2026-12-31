import type { AgentMessage } from '@kern/agent'
import type { ToolResultMessage } from '@kern/ai'

const INTERRUPTED_TOOL_RESULT_TEXT = 'Tool execution was interrupted before a result was recorded.'

/**
 * 规范化工具调用配对：每个带 toolCall 的 assistant 后面补齐缺失的合成 toolResult，
 * 丢弃没有对应 assistant toolCall 的孤立 toolResult，避免恢复/分支后上游 HTTP 400。
 */
export function normalizeToolResultPairs(messages: AgentMessage[]): AgentMessage[] {
  const result: AgentMessage[] = []
  let index = 0
  while (index < messages.length) {
    const message = messages[index]
    if (!message) {
      index += 1
      continue
    }
    if (message.role === 'assistant') {
      if (message.stopReason === 'error' || message.stopReason === 'aborted') {
        index += 1
        continue
      }
      const toolCalls = message.content.filter((block) => block.type === 'toolCall')
      if (toolCalls.length === 0) {
        result.push(message)
        index += 1
        continue
      }
      result.push(message)
      index += 1
      const existing = new Set<string>()
      while (index < messages.length && messages[index]?.role === 'toolResult') {
        const toolResult = messages[index] as ToolResultMessage
        index += 1
        if (existing.has(toolResult.toolCallId)) continue
        existing.add(toolResult.toolCallId)
        result.push(toolResult)
      }
      for (const call of toolCalls) {
        if (existing.has(call.id)) continue
        result.push({
          role: 'toolResult',
          toolCallId: call.id,
          toolName: call.name,
          content: [{ type: 'text', text: INTERRUPTED_TOOL_RESULT_TEXT }],
          details: undefined,
          isError: true,
          timestamp: Date.now()
        })
        existing.add(call.id)
      }
      continue
    }
    if (message.role === 'toolResult') {
      // 孤立 toolResult：前面没有匹配的 assistant toolCall，丢弃。
      index += 1
      continue
    }
    result.push(message)
    index += 1
  }
  return result
}

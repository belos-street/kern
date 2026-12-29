/**
 * Compaction 纯函数辅助：摘要消息、token 粗估、摘要输入 transcript 渲染与 prompt 常量。
 * 不依赖 SessionManager / AgentSession，便于单测与后续复用。
 */

import type { AgentMessage } from '@kern/agent'

export const COMPACTION_SUMMARY_PREFIX = '前情摘要：\n'
export const SUMMARY_MAX_TOKENS = 2048
const TOOL_OUTPUT_MAX_CHARS = 2000
const DEFAULT_TRANSCRIPT_BUDGET = 24_000

export const SUMMARIZE_SYSTEM_PROMPT = `你是一个对话压缩助手。请把给定的对话压缩成简洁、可供后续模型直接使用的摘要。
必须覆盖：
- 用户目标与约束
- 已做的改动（列出涉及的文件路径与关键内容）
- 工具执行的关键结果（命令输出、报错、查找结论）
- 未完成事项与下一步计划
只输出摘要正文，不要寒暄，不要编造未出现的信息。`

export function createCompactionSummaryMessage(
  summary: string,
  timestamp = Date.now()
): AgentMessage {
  return {
    role: 'user',
    content: [{ type: 'text', text: `${COMPACTION_SUMMARY_PREFIX}${summary}` }],
    timestamp
  }
}

function isCjkCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
    (codePoint >= 0x3040 && codePoint <= 0x30ff) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7af) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff)
  )
}

/** 粗略 token 估算：CJK 每字符约 1 token，其它字符约 3.5 字符/token。 */
export function estimateTextTokens(text: string): number {
  if (text === '') return 0
  let cjk = 0
  let other = 0
  for (const char of text) {
    const codePoint = char.codePointAt(0)
    if (codePoint !== undefined && isCjkCodePoint(codePoint)) cjk += 1
    else other += 1
  }
  return cjk + Math.ceil(other / 3.5)
}

function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (
      block &&
      typeof block === 'object' &&
      'type' in block &&
      block.type === 'text' &&
      'text' in block &&
      typeof block.text === 'string'
    ) {
      parts.push(block.text)
    }
  }
  return parts.join('\n')
}

export function messageToEstimateText(message: AgentMessage): string {
  switch (message.role) {
    case 'user':
      return `user:${textOfContent(message.content)}`
    case 'assistant': {
      const parts: string[] = []
      for (const block of message.content) {
        if (block.type === 'text') parts.push(`text:${block.text}`)
        else if (block.type === 'toolCall') {
          parts.push(`toolCall:${block.name}:${JSON.stringify(block.arguments)}`)
        }
      }
      return `assistant:${parts.join('\n')}`
    }
    case 'toolResult':
      return `toolResult:${message.toolName}:${textOfContent(message.content)}`
    case 'system':
      return `system:${String(message.content)}`
    default:
      try {
        return JSON.stringify(message)
      } catch {
        return String(message)
      }
  }
}

export function estimateMessageTokens(message: AgentMessage): number {
  return estimateTextTokens(messageToEstimateText(message)) + 4
}

export function estimateMessagesTokens(messages: AgentMessage[]): number {
  let total = 0
  for (const message of messages) total += estimateMessageTokens(message)
  return total
}

function truncateText(text: string, maxChars: number): string {
  const chars = Array.from(text)
  if (chars.length <= maxChars) return text
  return `${chars.slice(0, maxChars).join('')}\n…（已截断，共 ${chars.length} 字符）`
}

/** 摘要输入预算：模型窗口 25% token 换算成字符（×3.5）后与固定 24,000 字符取小，最低 2,000。 */
export function computeSummaryInputBudget(contextWindow: number): number {
  if (!(contextWindow > 0)) return DEFAULT_TRANSCRIPT_BUDGET
  const charBudget = Math.floor(contextWindow * 0.25 * 3.5)
  return Math.max(2000, Math.min(DEFAULT_TRANSCRIPT_BUDGET, charBudget))
}

function renderMessageForTranscript(message: AgentMessage): string {
  switch (message.role) {
    case 'user':
      return `[user]\n${textOfContent(message.content)}`
    case 'assistant': {
      if (message.stopReason === 'error' || message.stopReason === 'aborted') return ''
      const parts: string[] = []
      for (const block of message.content) {
        if (block.type === 'text') {
          if (block.text !== '') parts.push(block.text)
        } else if (block.type === 'toolCall') {
          parts.push(
            `[工具调用 ${block.name}] ${truncateText(JSON.stringify(block.arguments), TOOL_OUTPUT_MAX_CHARS)}`
          )
        }
      }
      if (parts.length === 0) return ''
      return `[assistant]\n${parts.join('\n')}`
    }
    case 'toolResult': {
      const content = textOfContent(message.content)
      const status = message.isError ? '错误' : '结果'
      return `[工具${status} ${message.toolName}]\n${truncateText(content, TOOL_OUTPUT_MAX_CHARS)}`
    }
    case 'system':
      return `[system]\n${String(message.content)}`
    default:
      return ''
  }
}

/**
 * 把消息渲染成纯文本 transcript，从最新消息往前累计到 maxChars，
 * 更早消息用占位提示替代，避免摘要请求本身超窗。
 */
export function renderTranscriptForSummary(
  messages: AgentMessage[],
  maxChars = DEFAULT_TRANSCRIPT_BUDGET
): string {
  const budget = Math.max(1, maxChars)
  const renderedMessages: string[] = []
  for (const message of messages) {
    if (!message) continue
    const rendered = renderMessageForTranscript(message)
    if (rendered.trim() !== '') renderedMessages.push(rendered)
  }
  const kept: string[] = []
  let used = 0
  let omitted = false
  for (let i = renderedMessages.length - 1; i >= 0; i--) {
    const rendered = renderedMessages[i]!
    const separator = kept.length > 0 ? 2 : 0
    if (used + rendered.length + separator > budget) {
      if (kept.length === 0) {
        kept.push(truncateText(rendered, budget))
        omitted = i > 0
      } else {
        omitted = true
      }
      break
    }
    kept.push(rendered)
    used += rendered.length + separator
  }
  const ordered = kept.reverse()
  const prefix = omitted ? '[更早内容已省略]\n\n' : ''
  return `${prefix}${ordered.join('\n\n')}`
}

export function buildSummaryRequestText(transcript: string): string {
  return `请总结以下对话历史：\n\n${transcript}`
}

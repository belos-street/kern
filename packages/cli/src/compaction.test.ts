import { describe, expect, test } from 'bun:test'
import type { AgentMessage } from '@kern/agent'
import type { AssistantMessage, ToolResultMessage, UserMessage } from '@kern/ai'
import {
  buildSummaryRequestText,
  COMPACTION_SUMMARY_PREFIX,
  computeSummaryInputBudget,
  createCompactionSummaryMessage,
  estimateMessageTokens,
  estimateMessagesTokens,
  estimateTextTokens,
  renderTranscriptForSummary
} from './compaction.ts'

function user(text: string): UserMessage {
  return { role: 'user', content: [{ type: 'text', text }], timestamp: 1 }
}

function assistant(
  content: AssistantMessage['content'],
  stopReason: AssistantMessage['stopReason'] = 'stop'
): AssistantMessage {
  return {
    role: 'assistant',
    content,
    api: 'faux',
    provider: 'faux',
    model: 'faux-1',
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 },
    stopReason,
    ...(stopReason === 'error' ? { errorMessage: 'boom' } : {}),
    timestamp: 2
  }
}

function toolResult(text: string, isError = false): ToolResultMessage {
  return {
    role: 'toolResult',
    toolCallId: 'call-1',
    toolName: 'bash',
    content: [{ type: 'text', text }],
    isError,
    timestamp: 3
  }
}

describe('compaction helpers', () => {
  test('creates a user summary message with prefix and timestamp', () => {
    const message = createCompactionSummaryMessage('SUMMARY', 12345)
    expect(message).toEqual({
      role: 'user',
      content: [{ type: 'text', text: `${COMPACTION_SUMMARY_PREFIX}SUMMARY` }],
      timestamp: 12345
    })
  })

  test('estimates tokens from text and messages, counting CJK closer to per-character', () => {
    expect(estimateTextTokens('')).toBe(0)
    expect(estimateTextTokens('abcd')).toBe(2)
    expect(estimateTextTokens('a'.repeat(8))).toBe(3)
    expect(estimateTextTokens('你好世界')).toBe(4)
    expect(estimateTextTokens('hi你好')).toBe(3)
    const messages: AgentMessage[] = [user('hello'), assistant([{ type: 'text', text: 'world' }])]
    expect(estimateMessageTokens(messages[0]!)).toBeGreaterThan(0)
    expect(estimateMessagesTokens(messages)).toBe(
      estimateMessageTokens(messages[0]!) + estimateMessageTokens(messages[1]!)
    )
  })

  test('computes summary input budget in chars from token window (x3.5), bounded 2000..24000', () => {
    expect(computeSummaryInputBudget(0)).toBe(24_000)
    expect(computeSummaryInputBudget(-1)).toBe(24_000)
    expect(computeSummaryInputBudget(4000)).toBe(3500)
    expect(computeSummaryInputBudget(16_000)).toBe(14_000)
    expect(computeSummaryInputBudget(1_000_000)).toBe(24_000)
  })

  test('renders transcript with roles, tool calls, truncation and skips thinking/errors', () => {
    const longOutput = 'x'.repeat(2500)
    const transcript = renderTranscriptForSummary(
      [
        user('please read the file'),
        assistant([{ type: 'thinking', thinking: 'HIDDEN-THINKING' }]),
        assistant(
          [
            { type: 'text', text: 'reading now' },
            { type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'a.ts' } }
          ],
          'toolUse'
        ),
        toolResult(longOutput, true),
        assistant([{ type: 'text', text: 'partial' }], 'error')
      ],
      24_000
    )
    expect(transcript).toContain('[user]\nplease read the file')
    expect(transcript).toContain('[assistant]\nreading now')
    expect(transcript).toContain('[工具调用 read]')
    expect(transcript).toContain('a.ts')
    expect(transcript).toContain('[工具错误 bash]')
    expect(transcript).not.toContain('HIDDEN-THINKING')
    expect(transcript).not.toContain('partial')
    expect(transcript).toContain('已截断')
    expect(transcript.length).toBeLessThan(4000)
  })

  test('omits older messages when over budget and keeps newest content', () => {
    const messages: AgentMessage[] = [user('OLD-' + 'a'.repeat(200)), user('NEW-' + 'b'.repeat(50))]
    const transcript = renderTranscriptForSummary(messages, 120)
    expect(transcript.startsWith('[更早内容已省略]')).toBe(true)
    expect(transcript).toContain('NEW-')
    expect(transcript).not.toContain('OLD-')
  })

  test('renders newest message truncated without false omitted-prefix for a single message', () => {
    const transcript = renderTranscriptForSummary([user('z'.repeat(500))], 80)
    expect(transcript).toContain('[user]')
    expect(transcript).toContain('已截断')
    expect(transcript.startsWith('[更早内容已省略]')).toBe(false)
    expect(transcript.length).toBeLessThan(200)
  })

  test('keeps surrogate pairs intact when truncating', () => {
    const transcript = renderTranscriptForSummary([user('😀'.repeat(100))], 30)
    expect(transcript).toContain('😀')
    expect(transcript).not.toContain('\uFFFD')
  })

  test('builds summary request text', () => {
    expect(buildSummaryRequestText('TRANSCRIPT')).toContain('TRANSCRIPT')
    expect(buildSummaryRequestText('TRANSCRIPT')).toContain('总结')
  })
})

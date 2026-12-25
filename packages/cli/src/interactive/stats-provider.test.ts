import { describe, test, expect } from 'bun:test'
import type { AssistantMessage, Message, Usage } from '@kern/ai'
import {
  formatTokens,
  computeCacheHitRate,
  computeUsageTotals,
  computeContextUsage
} from './stats-provider.ts'

function makeUsage(input: number, output: number, cacheRead: number, cacheWrite: number): Usage {
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite
  }
}

function makeAssistant(usage: Usage): AssistantMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text: 'hi' }],
    api: 'openai',
    provider: 'test',
    model: 'test-model',
    usage,
    stopReason: 'stop',
    timestamp: 0
  }
}

function makeUser(content: string): Message {
  return { role: 'user', content, timestamp: 0 }
}

function makeToolResult(content: string): Message {
  return {
    role: 'toolResult',
    toolCallId: 'call_1',
    toolName: 'test',
    content: [{ type: 'text', text: content }],
    isError: false,
    timestamp: 0
  }
}

describe('formatTokens', () => {
  test('count < 1000 返回整数字符串', () => {
    expect(formatTokens(0)).toBe('0')
    expect(formatTokens(999)).toBe('999')
  })

  test('1000 <= count < 10000 返回一位小数的 k 表示', () => {
    expect(formatTokens(1000)).toBe('1.0k')
    expect(formatTokens(2100)).toBe('2.1k')
    expect(formatTokens(9999)).toBe('10.0k')
  })

  test('10000 <= count < 1000000 返回整数 k 表示', () => {
    expect(formatTokens(10000)).toBe('10k')
    expect(formatTokens(128000)).toBe('128k')
    expect(formatTokens(999999)).toBe('1000k')
  })

  test('count >= 1000000 返回一位小数的 M 表示', () => {
    expect(formatTokens(1000000)).toBe('1.0M')
    expect(formatTokens(1500000)).toBe('1.5M')
  })
})

describe('computeCacheHitRate', () => {
  test('正常百分比 = cacheRead / (input + cacheRead + cacheWrite) * 100', () => {
    const usage = makeUsage(100, 50, 300, 100)
    expect(computeCacheHitRate(usage)).toBe(60)
  })

  test('cacheRead 和 cacheWrite 均为 0 时返回 null', () => {
    const usage = makeUsage(500, 50, 0, 0)
    expect(computeCacheHitRate(usage)).toBeNull()
  })

  test('分母 d <= 0 时返回 null', () => {
    expect(computeCacheHitRate(makeUsage(0, 0, 0, 0))).toBeNull()
  })
})

describe('computeUsageTotals', () => {
  test('混合 user/assistant/toolResult 消息时只统计 assistant', () => {
    const messages: Message[] = [
      makeUser('hello'),
      makeAssistant(makeUsage(100, 20, 30, 40)),
      makeToolResult('tool output'),
      makeAssistant(makeUsage(200, 40, 50, 60))
    ]
    expect(computeUsageTotals(messages)).toEqual({
      input: 300,
      output: 60,
      cacheRead: 80,
      cacheWrite: 100
    })
  })

  test('空消息列表返回全 0', () => {
    expect(computeUsageTotals([])).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
  })
})

describe('computeContextUsage', () => {
  test('usedTokens 取最后一条 assistant 消息的输入侧 token 数', () => {
    const messages: Message[] = [
      makeAssistant(makeUsage(100, 20, 30, 40)),
      makeUser('hello'),
      makeAssistant(makeUsage(200, 40, 50, 60))
    ]
    const stats = computeContextUsage(messages, 1000)
    expect(stats.usedTokens).toBe(310)
    expect(stats.contextWindow).toBe(1000)
    expect(stats.percent).toBe(31)
  })

  test('contextWindow 为 0 时 percent 返回 null', () => {
    const stats = computeContextUsage([makeAssistant(makeUsage(100, 20, 30, 40))], 0)
    expect(stats.usedTokens).toBe(170)
    expect(stats.percent).toBeNull()
  })

  test('没有 assistant 消息时 usedTokens 为 0', () => {
    const messages: Message[] = [makeUser('hello'), makeToolResult('output')]
    const stats = computeContextUsage(messages, 2000)
    expect(stats.usedTokens).toBe(0)
    expect(stats.percent).toBe(0)
  })

  test('末尾 assistant 为 error / aborted 时不把上下文占用清零，回退到最后一条有效响应', () => {
    const errorAssistant: Message = {
      ...makeAssistant(makeUsage(0, 0, 0, 0)),
      stopReason: 'error',
      errorMessage: 'boom'
    }
    const abortedAssistant: Message = {
      ...makeAssistant(makeUsage(0, 0, 0, 0)),
      stopReason: 'aborted'
    }
    const messages: Message[] = [
      makeAssistant(makeUsage(500, 50, 0, 0)),
      errorAssistant,
      abortedAssistant
    ]
    const stats = computeContextUsage(messages, 1000)
    expect(stats.usedTokens).toBe(500)
    expect(stats.percent).toBe(50)
  })
})

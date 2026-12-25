import { describe, expect, test } from 'bun:test'
import type { AgentEvent } from '@kern/agent'
import type { AssistantMessage } from '@kern/ai'
import { applyAgentEvent, createChatViewState } from './adapter.ts'
import type { ChatBlock, ChatViewState } from './adapter.ts'

function at(blocks: ChatBlock[], index: number): ChatBlock {
  const block = blocks[index]
  if (!block) throw new Error('unreachable')
  return block
}

function assistantMessage(): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: 'test',
    provider: 'test',
    model: 'test-model',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0
    },
    stopReason: 'stop',
    timestamp: 0
  }
}

function messageUpdate(
  delta: string,
  contentIndex: number
): Extract<AgentEvent, { type: 'message_update' }> {
  return {
    type: 'message_update',
    message: assistantMessage(),
    assistantMessageEvent: {
      type: 'text_delta',
      contentIndex,
      delta,
      partial: assistantMessage()
    }
  }
}

function thinkingDeltaEvent(delta: string, contentIndex: number): AgentEvent {
  return {
    type: 'message_update',
    message: assistantMessage(),
    assistantMessageEvent: {
      type: 'thinking_delta',
      contentIndex,
      delta,
      partial: assistantMessage()
    }
  }
}

describe('createChatViewState', () => {
  test('初始状态为空', () => {
    const state = createChatViewState()
    expect(state.blocks).toEqual([])
    expect(state.assistantSeq).toBe(-1)
    expect(state.activeAssistant).toBe(false)
  })
})

describe('message_start / message_end', () => {
  test('user 的 message_start 不改变 state（返回原引用）', () => {
    const state = createChatViewState()
    const event: AgentEvent = {
      type: 'message_start',
      message: { role: 'user', content: 'hi', timestamp: 0 }
    }
    const next = applyAgentEvent(state, event)
    expect(next).toBe(state)
    expect(next.assistantSeq).toBe(-1)
    expect(next.activeAssistant).toBe(false)
  })

  test('toolResult 的 message_start 不改变 state（返回原引用）', () => {
    const state = createChatViewState()
    const event: AgentEvent = {
      type: 'message_start',
      message: {
        role: 'toolResult',
        toolCallId: 'x',
        toolName: 'y',
        content: [],
        details: undefined,
        isError: false,
        timestamp: 0
      }
    }
    expect(applyAgentEvent(state, event)).toBe(state)
  })

  test('第 1 条 assistant 的 message_start：assistantSeq=0，activeAssistant=true，blocks 引用不变', () => {
    const state = createChatViewState()
    const event: AgentEvent = { type: 'message_start', message: assistantMessage() }
    const next = applyAgentEvent(state, event)
    expect(next.assistantSeq).toBe(0)
    expect(next.activeAssistant).toBe(true)
    expect(next.blocks).toBe(state.blocks)
    expect(next).not.toBe(state)
  })

  test('message_end 把 streaming thinking 标为 done，activeAssistant 置 false', () => {
    let state: ChatViewState = createChatViewState()
    state = applyAgentEvent(state, { type: 'message_start', message: assistantMessage() })
    state = applyAgentEvent(state, {
      type: 'message_update',
      message: assistantMessage(),
      assistantMessageEvent: {
        type: 'thinking_start',
        contentIndex: 0,
        partial: assistantMessage()
      }
    })
    state = applyAgentEvent(state, thinkingDeltaEvent('abc', 0))
    state = applyAgentEvent(state, { type: 'message_end', message: assistantMessage() })
    expect(state.activeAssistant).toBe(false)
    const block = at(state.blocks, 0)
    expect(block.kind).toBe('thinking')
    if (block.kind !== 'thinking') throw new Error('unreachable')
    expect(block.status).toBe('done')
    expect(block.durationMs).toBeUndefined()
  })
})

describe('message_update', () => {
  test('activeAssistant=false 时 message_update 返回原引用', () => {
    const state = createChatViewState()
    const next = applyAgentEvent(state, messageUpdate('hi', 0))
    expect(next).toBe(state)
  })

  test('未发 thinking_start 时 thinking_delta 不自动建块（blocks 不变）', () => {
    let state: ChatViewState = createChatViewState()
    state = applyAgentEvent(state, { type: 'message_start', message: assistantMessage() })
    const next = applyAgentEvent(state, thinkingDeltaEvent('abc', 0))
    expect(next).toBe(state)
    expect(next.blocks).toHaveLength(0)
  })

  test('thinking_delta 找不到对应块时返回原引用', () => {
    const state = createChatViewState()
    expect(applyAgentEvent(state, thinkingDeltaEvent('abc', 0))).toBe(state)
  })

  test('thinking_end 找不到对应块时返回原引用', () => {
    const state = createChatViewState()
    const event: AgentEvent = {
      type: 'message_update',
      message: assistantMessage(),
      assistantMessageEvent: {
        type: 'thinking_end',
        contentIndex: 0,
        content: 'abc',
        partial: assistantMessage()
      }
    }
    expect(applyAgentEvent(state, event)).toBe(state)
  })

  test('thinking 块累积增量，text_delta 到来时自动关闭 thinking 且 durationMs 为 undefined', () => {
    let state: ChatViewState = createChatViewState()
    state = applyAgentEvent(state, { type: 'message_start', message: assistantMessage() })
    state = applyAgentEvent(state, {
      type: 'message_update',
      message: assistantMessage(),
      assistantMessageEvent: {
        type: 'thinking_start',
        contentIndex: 0,
        partial: assistantMessage()
      }
    })
    state = applyAgentEvent(state, thinkingDeltaEvent('a', 0))
    state = applyAgentEvent(state, thinkingDeltaEvent('b', 0))
    expect(state.blocks).toHaveLength(1)
    const first = at(state.blocks, 0)
    if (first.kind !== 'thinking') throw new Error('unreachable')
    expect(first.text).toBe('ab')
    expect(first.status).toBe('streaming')
    state = applyAgentEvent(state, messageUpdate('hi', 0))
    const block = at(state.blocks, 0)
    if (block.kind !== 'thinking') throw new Error('unreachable')
    expect(block.status).toBe('done')
    expect(block.durationMs).toBeUndefined()
  })

  test('两个不同 contentIndex 的 thinking 不串台', () => {
    let state: ChatViewState = createChatViewState()
    state = applyAgentEvent(state, { type: 'message_start', message: assistantMessage() })
    state = applyAgentEvent(state, {
      type: 'message_update',
      message: assistantMessage(),
      assistantMessageEvent: {
        type: 'thinking_start',
        contentIndex: 0,
        partial: assistantMessage()
      }
    })
    state = applyAgentEvent(state, {
      type: 'message_update',
      message: assistantMessage(),
      assistantMessageEvent: {
        type: 'thinking_start',
        contentIndex: 1,
        partial: assistantMessage()
      }
    })
    state = applyAgentEvent(state, thinkingDeltaEvent('A', 0))
    state = applyAgentEvent(state, thinkingDeltaEvent('B', 1))
    state = applyAgentEvent(state, thinkingDeltaEvent('C', 0))
    const b0 = at(state.blocks, 0)
    const b1 = at(state.blocks, 1)
    if (b0.kind !== 'thinking' || b1.kind !== 'thinking') throw new Error('unreachable')
    expect(b0.key).toBe('th-0-0')
    expect(b1.key).toBe('th-0-1')
    expect(b0.text).toBe('AC')
    expect(b1.text).toBe('B')
  })

  test('text_delta 按 contentIndex 建块：key 分别为 tx-0-1 与 tx-0-2，blocks 长度 +2', () => {
    let state: ChatViewState = createChatViewState()
    state = applyAgentEvent(state, { type: 'message_start', message: assistantMessage() })
    state = applyAgentEvent(state, messageUpdate('hi', 1))
    state = applyAgentEvent(state, messageUpdate('yo', 2))
    expect(state.blocks).toHaveLength(2)
    const keys = state.blocks.map((b) => b.key)
    expect(keys).toEqual(['tx-0-1', 'tx-0-2'])
  })

  test('同 contentIndex 的 text_delta 不可变追加到已有块', () => {
    let state: ChatViewState = createChatViewState()
    state = applyAgentEvent(state, { type: 'message_start', message: assistantMessage() })
    state = applyAgentEvent(state, messageUpdate('a', 0))
    state = applyAgentEvent(state, messageUpdate('b', 0))
    const block = at(state.blocks, 0)
    if (block.kind !== 'text') throw new Error('unreachable')
    expect(block.text).toBe('ab')
    expect(state.blocks).toHaveLength(1)
  })

  test('thinking_end 只补 durationMs（thinking 已被 text_delta 关闭的场景）', () => {
    let state: ChatViewState = createChatViewState()
    state = applyAgentEvent(state, { type: 'message_start', message: assistantMessage() })
    state = applyAgentEvent(state, {
      type: 'message_update',
      message: assistantMessage(),
      assistantMessageEvent: {
        type: 'thinking_start',
        contentIndex: 0,
        partial: assistantMessage()
      }
    })
    state = applyAgentEvent(state, messageUpdate('hi', 0))
    state = applyAgentEvent(state, {
      type: 'message_update',
      message: assistantMessage(),
      assistantMessageEvent: {
        type: 'thinking_end',
        contentIndex: 0,
        content: '',
        partial: assistantMessage()
      }
    })
    const block = at(state.blocks, 0)
    if (block.kind !== 'thinking') throw new Error('unreachable')
    expect(block.status).toBe('done')
    expect(typeof block.durationMs).toBe('number')
  })

  test('agent_start / agent_end / turn_start / turn_end / tool_execution_update 等未处理事件返回原引用', () => {
    const state = createChatViewState()
    expect(applyAgentEvent(state, { type: 'agent_start' })).toBe(state)
    expect(applyAgentEvent(state, { type: 'agent_end', messages: [] })).toBe(state)
    expect(applyAgentEvent(state, { type: 'turn_start' })).toBe(state)
    expect(
      applyAgentEvent(state, { type: 'turn_end', message: assistantMessage(), toolResults: [] })
    ).toBe(state)
  })
})

describe('tool 块', () => {
  test('tool_execution_start 追加 tool 块，argsPreview 为 JSON 原样（不超 80 字符）', () => {
    let state: ChatViewState = createChatViewState()
    state = applyAgentEvent(state, {
      type: 'tool_execution_start',
      toolCallId: 'call_A',
      toolName: 'read',
      args: { a: '1' }
    })
    expect(state.blocks).toHaveLength(1)
    const block = at(state.blocks, 0)
    if (block.kind !== 'tool') throw new Error('unreachable')
    expect(block.key).toBe('tool-call_A')
    expect(block.toolName).toBe('read')
    expect(block.argsPreview).toBe(JSON.stringify({ a: '1' }))
    expect(block.status).toBe('running')
    expect(block.isError).toBeUndefined()
  })

  test('tool_execution_end 按 key 找块并标 done，isError 与 durationMs 正确', () => {
    let state: ChatViewState = createChatViewState()
    state = applyAgentEvent(state, {
      type: 'tool_execution_start',
      toolCallId: 'call_A',
      toolName: 'read',
      args: {}
    })
    state = applyAgentEvent(state, {
      type: 'tool_execution_end',
      toolCallId: 'call_A',
      toolName: 'read',
      result: { content: [], details: undefined, isError: false },
      isError: false,
      durationMs: 42
    })
    const block = at(state.blocks, 0)
    if (block.kind !== 'tool') throw new Error('unreachable')
    expect(block.status).toBe('done')
    expect(block.isError).toBe(false)
    expect(block.durationMs).toBe(42)
  })

  test('tool_execution_end 找不到对应块时返回原引用', () => {
    const state = createChatViewState()
    expect(
      applyAgentEvent(state, {
        type: 'tool_execution_end',
        toolCallId: 'nope',
        toolName: 'read',
        result: { content: [], details: undefined, isError: false },
        isError: false
      })
    ).toBe(state)
  })

  test('activeAssistant=false 时工具事件仍被处理（不受 activeAssistant 限制）', () => {
    let state: ChatViewState = createChatViewState()
    state = applyAgentEvent(state, { type: 'message_start', message: assistantMessage() })
    state = applyAgentEvent(state, { type: 'message_end', message: assistantMessage() })
    expect(state.activeAssistant).toBe(false)
    state = applyAgentEvent(state, {
      type: 'tool_execution_start',
      toolCallId: 'call_A',
      toolName: 'read',
      args: {}
    })
    expect(state.blocks).toHaveLength(1)
    const block = at(state.blocks, 0)
    if (block.kind !== 'tool') throw new Error('unreachable')
    expect(block.status).toBe('running')
  })

  test('并行工具：call_A 先发 start、call_B 后发 start，call_B 先 end，A 仍在前面且状态正确', () => {
    let state: ChatViewState = createChatViewState()
    state = applyAgentEvent(state, { type: 'message_start', message: assistantMessage() })
    state = applyAgentEvent(state, { type: 'message_end', message: assistantMessage() })
    state = applyAgentEvent(state, {
      type: 'tool_execution_start',
      toolCallId: 'call_A',
      toolName: 'read',
      args: {}
    })
    state = applyAgentEvent(state, {
      type: 'tool_execution_start',
      toolCallId: 'call_B',
      toolName: 'write',
      args: {}
    })
    state = applyAgentEvent(state, {
      type: 'tool_execution_end',
      toolCallId: 'call_B',
      toolName: 'write',
      result: { content: [], details: undefined, isError: false },
      isError: false,
      durationMs: 7
    })
    expect(state.blocks.map((b) => b.key)).toEqual(['tool-call_A', 'tool-call_B'])
    const b = at(state.blocks, 1)
    if (b.kind !== 'tool') throw new Error('unreachable')
    expect(b.status).toBe('done')
    expect(b.durationMs).toBe(7)
    const a = at(state.blocks, 0)
    if (a.kind !== 'tool') throw new Error('unreachable')
    expect(a.status).toBe('running')
  })
})

describe('不可变性与深冻结', () => {
  test('深冻结的 state 与 blocks 调用 applyAgentEvent 不抛 TypeError', () => {
    let state: ChatViewState = createChatViewState()
    state = applyAgentEvent(state, { type: 'message_start', message: assistantMessage() })
    state = applyAgentEvent(state, messageUpdate('hi', 0))
    // 深冻结整个 state 与其 blocks 数组及每个块对象
    const frozen: ChatViewState = Object.freeze({
      ...state,
      blocks: Object.freeze(state.blocks.map((b) => Object.freeze(b)))
    }) as ChatViewState
    // 冻结对象上继续归约：只能构造新对象，不能抛 TypeError
    const next = applyAgentEvent(frozen, {
      type: 'tool_execution_start',
      toolCallId: 'call_A',
      toolName: 'read',
      args: {}
    })
    expect(next).not.toBe(frozen)
    expect(next.blocks).not.toBe(frozen.blocks)
    expect(next.blocks).toHaveLength(2)
    const appended = at(next.blocks, 1)
    if (appended.kind !== 'tool') throw new Error('unreachable')
    expect(appended.key).toBe('tool-call_A')
    expect(appended).not.toBe(frozen.blocks[0])
    expect(frozen.blocks).toHaveLength(1)
  })

  test('message_update 的 text 追加不改变原块对象', () => {
    let state: ChatViewState = createChatViewState()
    state = applyAgentEvent(state, { type: 'message_start', message: assistantMessage() })
    state = applyAgentEvent(state, messageUpdate('a', 0))
    const before = at(state.blocks, 0)
    state = applyAgentEvent(state, messageUpdate('b', 0))
    const after = at(state.blocks, 0)
    expect(after).not.toBe(before)
    if (before.kind !== 'text' || after.kind !== 'text') throw new Error('unreachable')
    expect(before.text).toBe('a')
    expect(after.text).toBe('ab')
  })
})

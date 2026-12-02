import { describe, expect, test } from 'bun:test'
import type { AssistantMessage, ToolMessage } from './protocol.ts'
import {
  addUsage,
  assertMessagePairing,
  createRunState,
  failResult,
  okResult
} from './state.ts'

const assistantWithCall: AssistantMessage = {
  role: 'assistant',
  content: [
    { type: 'text', text: 'reading file' },
    { type: 'tool-use', call: { id: 'call-1', name: 'read', input: {} } }
  ]
}

const toolResultMessage: ToolMessage = {
  role: 'tool',
  toolCallId: 'call-1',
  content: [{ type: 'text', text: 'ok' }]
}

describe('createRunState', () => {
  test('creates the v0.1 defaults', () => {
    const state = createRunState('thread-1', 'run-1')

    expect(state.version).toBe(1)
    expect(state.threadId).toBe('thread-1')
    expect(state.runId).toBe('run-1')
    expect(state.status).toBe('running')
    expect(state.phase).toBe('model')
    expect(state.seq).toBe(0)
    expect(state.runStep).toBe(0)
    expect(state.totalSteps).toBe(0)
    expect(state.usage).toEqual({ inputTokens: 0, outputTokens: 0 })
    expect(state.runUsage).toEqual({ inputTokens: 0, outputTokens: 0 })
    expect(state.messages).toEqual([])
    expect(state.pendingToolCalls).toEqual([])
    expect(state.pendingApprovals).toEqual([])
    expect(state.metadata).toEqual({})
  })
})

describe('usage and tool results', () => {
  test('adds usage with optional fields', () => {
    const left = {
      inputTokens: 1,
      outputTokens: 2,
      cachedInputTokens: 3
    }
    const right = {
      inputTokens: 4,
      outputTokens: 5,
      reasoningTokens: 6
    }

    expect(addUsage(left, right)).toEqual({
      inputTokens: 5,
      outputTokens: 7,
      cachedInputTokens: 3,
      reasoningTokens: 6
    })
  })

  test('builds ok and failed results', () => {
    expect(okResult('text')).toEqual({
      ok: true,
      content: [{ type: 'text', text: 'text' }]
    })

    expect(failResult('E_BAD', 'bad input')).toEqual({
      ok: false,
      content: [{ type: 'text', text: 'bad input' }],
      error: { code: 'E_BAD', message: 'bad input' }
    })
  })
})

describe('assertMessagePairing', () => {
  test('accepts a paired tool_use and tool_result', () => {
    const state = createRunState('thread-1', 'run-1')
    state.messages = [assistantWithCall, toolResultMessage]

    expect(() => assertMessagePairing(state)).not.toThrow()
  })

  test('rejects an orphan tool_result', () => {
    const state = createRunState('thread-1', 'run-1')
    state.messages = [toolResultMessage]

    expect(() => assertMessagePairing(state)).toThrow(
      'orphan tool_result: call-1'
    )
  })

  test('rejects a missing tool_result when nothing is pending', () => {
    const state = createRunState('thread-1', 'run-1')
    state.messages = [assistantWithCall]

    expect(() => assertMessagePairing(state)).toThrow(
      'missing tool_result: call-1'
    )
  })

  test('rejects duplicate tool_result', () => {
    const state = createRunState('thread-1', 'run-1')
    state.messages = [assistantWithCall, toolResultMessage, toolResultMessage]

    expect(() => assertMessagePairing(state)).toThrow(
      'duplicate tool_result: call-1'
    )
  })

  test('rejects pending work at a terminal state', () => {
    const state = createRunState('thread-1', 'run-1')
    state.status = 'done'
    state.pendingToolCalls = [
      {
        call: { id: 'call-1', name: 'read', input: {} },
        status: 'pending'
      }
    ]

    expect(() => assertMessagePairing(state)).toThrow(
      'pendingToolCalls must be empty at terminal state'
    )
  })
})

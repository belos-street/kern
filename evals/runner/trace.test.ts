import { describe, expect, test } from 'bun:test'
import { computeTraceMetrics, parseEventLine, parseEventStreamText } from './trace.ts'
import type { StepResult } from './types.ts'

function step(exitCode: number, expectedExitCode = 0): StepResult {
  return { index: 0, exitCode, expectedExitCode, timedOut: false, signal: null, wallMs: 10 }
}

describe('event parsing', () => {
  test('parseEventLine attaches stepIndex and counts invalid lines', () => {
    const parsed = parseEventLine('{"type":"agent_start"}', 2)
    expect(parsed.invalid).toBe(false)
    expect(parsed.event).toEqual({ type: 'agent_start', stepIndex: 2 })
    expect(parseEventLine('not json', 0).invalid).toBe(true)
    expect(parseEventLine('[]', 0).invalid).toBe(true)
    expect(parseEventLine('   ', 0)).toEqual({ invalid: false })
  })

  test('parseEventStreamText skips blanks and counts invalid', () => {
    const parsed = parseEventStreamText(
      '{"type":"turn_start"}\n\nbad-line\n{"type":"agent_end"}\n',
      1
    )
    expect(parsed.events).toHaveLength(2)
    expect(parsed.events.every((event) => event.stepIndex === 1)).toBe(true)
    expect(parsed.invalidJsonLines).toBe(1)
  })
})

describe('computeTraceMetrics', () => {
  test('aggregates turns, tools, usage and provider error signals', () => {
    const events = [
      { type: 'turn_start' },
      {
        type: 'message_end',
        message: {
          role: 'assistant',
          stopReason: 'toolUse',
          durationMs: 120,
          usage: { input: 100, output: 20, cacheRead: 10, cacheWrite: 0, totalTokens: 130 }
        }
      },
      { type: 'tool_execution_start', toolName: 'read' },
      { type: 'tool_execution_end', toolName: 'read', isError: false },
      { type: 'tool_execution_start', toolName: 'edit' },
      { type: 'tool_execution_end', toolName: 'edit', isError: true },
      { type: 'message_update', assistantMessageEvent: { type: 'error' } }
    ]
    const metrics = computeTraceMetrics(events, [step(0)], 2)
    expect(metrics.turns).toBe(1)
    expect(metrics.assistantMessages).toBe(1)
    expect(metrics.toolCalls).toBe(2)
    expect(metrics.toolCallsByName).toEqual({ read: 1, edit: 1 })
    expect(metrics.failedToolCalls).toBe(1)
    expect(metrics.toolErrorRate).toBe(0.5)
    expect(metrics.tokens).toEqual({
      input: 100,
      output: 20,
      cacheRead: 10,
      cacheWrite: 0,
      totalTokens: 130
    })
    expect(metrics.usageReported).toBe(true)
    expect(metrics.modelDurationMs).toBe(120)
    expect(metrics.providerErrorFromEvents).toBe(true)
    expect(metrics.invalidJsonLines).toBe(2)
  })

  test('treats all-zero usage as missing and detects exit flags', () => {
    const events = [
      {
        type: 'message_end',
        message: {
          role: 'assistant',
          stopReason: 'stop',
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 }
        }
      }
    ]
    const metrics = computeTraceMetrics(events, [step(2, 0), step(130, 0)])
    expect(metrics.usageReported).toBe(false)
    expect(metrics.toolErrorRate).toBeNull()
    expect(metrics.providerErrorFromEvents).toBe(false)
    expect(metrics.maxTurnsHit).toBe(true)
    expect(metrics.aborted).toBe(true)
  })
})

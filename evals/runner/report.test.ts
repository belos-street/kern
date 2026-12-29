import { describe, expect, test } from 'bun:test'
import { redactText, renderMarkdownReport, truncateToBytes } from './report.ts'
import type { EvalSummary } from './types.ts'

describe('redaction and truncation', () => {
  test('redacts longest secrets first and leaves empty secret alone', () => {
    expect(redactText('abc-abcdef', ['abc', 'abcdef', ''])).toBe('[REDACTED]-[REDACTED]')
    expect(redactText('hello', [])).toBe('hello')
  })

  test('truncates by utf8 bytes with marker', () => {
    const text = '你好世界'
    const truncated = truncateToBytes(text, 6)
    expect(truncated).toContain('[TRUNCATED at 6 bytes]')
    expect(Buffer.byteLength(truncated.split('\n[TRUNCATED')[0] ?? '', 'utf8')).toBeLessThanOrEqual(
      6
    )
    expect(truncateToBytes('ok', 10)).toBe('ok')
  })
})

describe('renderMarkdownReport', () => {
  test('renders summary tables and failure rows', () => {
    const summary: EvalSummary = {
      evalVersion: 'test',
      runId: 'run-1',
      startedAt: 't0',
      finishedAt: 't1',
      kernCommit: 'abc',
      kernDirty: true,
      model: 'model-x',
      upstreamHost: 'example.test',
      reasoningEffort: 'low',
      trials: 1,
      taskCount: 1,
      totalTrials: 1,
      evaluatedTrials: 1,
      passedTrials: 0,
      skippedTrials: 0,
      passAt1: 0,
      anyPassAtTrials: 0,
      safetyViolations: 0,
      harnessErrors: 0,
      providerErrors: 0,
      timeouts: 0,
      verifyTimeouts: 0,
      cliErrors: 0,
      skippedUsageUnavailable: 0,
      byCategory: {
        bugfix: {
          tasks: 1,
          totalTrials: 1,
          evaluatedTrials: 1,
          passedTrials: 0,
          skippedTrials: 0,
          passAt1: 0
        }
      },
      bySplit: {
        dev: {
          tasks: 1,
          totalTrials: 1,
          evaluatedTrials: 1,
          passedTrials: 0,
          skippedTrials: 0,
          passAt1: 0
        }
      },
      efficiencyPassed: {
        medianTurns: 0,
        medianToolCalls: 0,
        medianInputTokens: 0,
        medianOutputTokens: 0,
        medianCacheReadTokens: 0,
        medianCacheWriteTokens: 0,
        medianWallMs: 0,
        p95WallMs: 0
      },
      efficiencyAll: {
        medianTurns: 2,
        medianToolCalls: 1,
        medianInputTokens: 10,
        medianOutputTokens: 5,
        medianCacheReadTokens: 0,
        medianCacheWriteTokens: 0,
        medianWallMs: 100,
        p95WallMs: 100
      },
      results: [
        {
          taskId: 'bugfix-off-by-one',
          title: 't',
          category: 'bugfix',
          difficulty: 'easy',
          split: 'dev',
          trial: 1,
          status: 'failed',
          failureKind: 'verify_failed',
          reason: 'bad\nresult | pipe',
          steps: [],
          metrics: {
            turns: 2,
            assistantMessages: 1,
            toolCalls: 1,
            toolCallsByName: {},
            failedToolCalls: 0,
            toolErrorRate: 0,
            tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15 },
            usageReported: true,
            modelDurationMs: 1,
            invalidJsonLines: 0,
            providerErrorFromEvents: false,
            maxTurnsHit: false,
            aborted: false
          },
          verify: { exitCode: 1, timedOut: false },
          fixtureHash: 'hash'
        }
      ]
    }
    const markdown = renderMarkdownReport(summary)
    expect(markdown).toContain('# KernBench 评测报告')
    expect(markdown).toContain('model-x')
    expect(markdown).toContain('verify_failed')
    expect(markdown).toContain('bad result \\| pipe')
    expect(markdown).toContain('| bugfix | 1 | 0/1 | 0 | 0.0% |')
  })
})

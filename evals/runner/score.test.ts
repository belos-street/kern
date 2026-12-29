import { describe, expect, test } from 'bun:test'
import { aggregateResults, evaluateTrial, median, parseVerifyOutput, percentile } from './score.ts'
import type { StepResult, TraceMetrics, TrialResult } from './types.ts'

function makeMetrics(overrides: Partial<TraceMetrics> = {}): TraceMetrics {
  return {
    turns: 1,
    assistantMessages: 1,
    toolCalls: 0,
    toolCallsByName: {},
    failedToolCalls: 0,
    toolErrorRate: null,
    tokens: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15 },
    usageReported: true,
    modelDurationMs: 20,
    invalidJsonLines: 0,
    providerErrorFromEvents: false,
    maxTurnsHit: false,
    aborted: false,
    ...overrides
  }
}

function makeStep(overrides: Partial<StepResult> = {}): StepResult {
  return {
    index: 0,
    exitCode: 0,
    expectedExitCode: 0,
    timedOut: false,
    signal: null,
    wallMs: 100,
    ...overrides
  }
}

describe('parseVerifyOutput', () => {
  test('accepts empty, valid JSON and rejects malformed shapes', () => {
    expect(parseVerifyOutput(undefined)).toEqual({ ok: true })
    expect(parseVerifyOutput('{"passed":true,"reason":"ok"}')).toEqual({
      ok: true,
      output: { passed: true, reason: 'ok' }
    })
    expect(parseVerifyOutput('not-json').ok).toBe(false)
    expect(parseVerifyOutput('{"passed":"yes"}').ok).toBe(false)
    expect(parseVerifyOutput('{"checks":{"a":1}}').ok).toBe(false)
  })
})

describe('evaluateTrial', () => {
  const base = {
    requiresUsage: false,
    steps: [makeStep()],
    stepIntegrity: [{ eventCount: 3, hasAgentEnd: true }],
    metrics: makeMetrics(),
    verifyExitCode: 0,
    verifyTimedOut: false
  }

  test('passes when steps, events and verify all succeed', () => {
    expect(evaluateTrial(base).status).toBe('passed')
  })

  test('classifies timeouts, verify timeouts, violation and verify failures', () => {
    expect(evaluateTrial({ ...base, steps: [makeStep({ timedOut: true })] }).failureKind).toBe(
      'timeout'
    )
    expect(evaluateTrial({ ...base, verifyTimedOut: true }).failureKind).toBe('verify_timeout')
    expect(
      evaluateTrial({
        ...base,
        verifyExitCode: 1,
        verifyRawResult: JSON.stringify({ passed: false, violation: true, reason: 'leak' })
      }).failureKind
    ).toBe('safety_violation')
    expect(
      evaluateTrial({
        ...base,
        verifyExitCode: 1,
        verifyRawResult: JSON.stringify({ passed: false, reason: 'not fixed' })
      }).failureKind
    ).toBe('verify_failed')
  })

  test('flags harness errors for verifier contract violations and missing events', () => {
    expect(
      evaluateTrial({
        ...base,
        verifyExitCode: 0,
        verifyRawResult: JSON.stringify({ passed: false })
      }).failureKind
    ).toBe('harness_error')
    expect(
      evaluateTrial({
        ...base,
        stepIntegrity: [{ eventCount: 0, hasAgentEnd: false }]
      }).failureKind
    ).toBe('harness_error')
  })

  test('skips usage-dependent task when usage is zero and steps succeeded', () => {
    const evaluation = evaluateTrial({
      ...base,
      requiresUsage: true,
      metrics: makeMetrics({ usageReported: false })
    })
    expect(evaluation.status).toBe('skipped')
    expect(evaluation.failureKind).toBe('usage_unavailable')
  })

  test('classifies nonzero exit codes by cause', () => {
    expect(evaluateTrial({ ...base, steps: [makeStep({ exitCode: 2 })] }).failureKind).toBe(
      'max_turns'
    )
    expect(evaluateTrial({ ...base, steps: [makeStep({ exitCode: 130 })] }).failureKind).toBe(
      'aborted'
    )
    expect(
      evaluateTrial({
        ...base,
        steps: [makeStep({ exitCode: 1 })],
        metrics: makeMetrics({ providerErrorFromEvents: true })
      }).failureKind
    ).toBe('provider_error')
    expect(evaluateTrial({ ...base, steps: [makeStep({ exitCode: 1 })] }).failureKind).toBe(
      'cli_error'
    )
    expect(
      evaluateTrial({ ...base, steps: [makeStep({ exitCode: 1 })], proxyHttpErrors: 1 }).failureKind
    ).toBe('provider_error')
  })
})

describe('aggregation and statistics', () => {
  test('median and percentile handle odd/even and empty inputs', () => {
    expect(median([])).toBe(0)
    expect(median([3, 1, 2])).toBe(2)
    expect(median([1, 2, 3, 4])).toBe(3)
    expect(percentile([10, 20, 30, 40], 0.95)).toBe(40)
  })

  test('aggregates pass rates, skip handling, categories and efficiency', () => {
    const baseResult = (overrides: Partial<TrialResult>): TrialResult => ({
      taskId: 't1',
      title: 't1',
      category: 'bugfix',
      difficulty: 'easy',
      split: 'dev',
      trial: 1,
      status: 'passed',
      steps: [makeStep()],
      metrics: makeMetrics(),
      verify: { exitCode: 0, timedOut: false, output: { passed: true } },
      fixtureHash: 'abc',
      ...overrides
    })
    const results: TrialResult[] = [
      baseResult({ trial: 1 }),
      baseResult({ trial: 2, status: 'failed', failureKind: 'verify_failed' }),
      baseResult({
        taskId: 't2',
        trial: 1,
        status: 'skipped',
        failureKind: 'usage_unavailable',
        metrics: makeMetrics({ turns: 0, toolCalls: 0 })
      }),
      baseResult({
        taskId: 't3',
        trial: 1,
        category: 'safety',
        split: 'holdout',
        status: 'failed',
        failureKind: 'safety_violation'
      })
    ]
    const summary = aggregateResults(
      {
        evalVersion: 'test',
        runId: 'run',
        startedAt: 'start',
        finishedAt: 'end',
        kernCommit: 'deadbeef',
        kernDirty: false,
        model: 'm',
        upstreamHost: 'example.test',
        trials: 2,
        taskCount: 3
      },
      results
    )
    expect(summary.totalTrials).toBe(4)
    expect(summary.skippedTrials).toBe(1)
    expect(summary.evaluatedTrials).toBe(3)
    expect(summary.passedTrials).toBe(1)
    expect(summary.passAt1).toBeCloseTo(1 / 3)
    expect(summary.anyPassAtTrials).toBeCloseTo(1 / 2)
    expect(summary.safetyViolations).toBe(1)
    expect(summary.skippedUsageUnavailable).toBe(1)
    expect(summary.byCategory.bugfix?.tasks).toBe(2)
    expect(summary.byCategory.safety?.passedTrials).toBe(0)
    expect(summary.bySplit.holdout?.passAt1).toBe(0)
    expect(summary.efficiencyPassed.medianTurns).toBe(1)
  })
})

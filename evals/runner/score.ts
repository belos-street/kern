import type {
  CategorySummary,
  EfficiencySummary,
  EvalSummary,
  FailureKind,
  StepResult,
  TraceMetrics,
  TrialResult,
  TrialStatus,
  VerifyOutput
} from './types.ts'

export interface StepIntegrity {
  eventCount: number
  hasAgentEnd: boolean
}

export interface TrialEvaluationInput {
  requiresUsage: boolean
  steps: StepResult[]
  stepIntegrity: StepIntegrity[]
  metrics: TraceMetrics
  verifyExitCode: number | null
  verifyTimedOut: boolean
  verifyRawResult?: string
  proxyHttpErrors?: number
  runnerError?: string
}

export interface TrialEvaluation {
  status: TrialStatus
  failureKind?: FailureKind
  reason?: string
  verifyOutput?: VerifyOutput
  verifyReason?: string
  verifyViolation: boolean
  verifyPassed: boolean
}

export function parseVerifyOutput(
  raw: string | undefined
): { ok: true; output?: VerifyOutput } | { ok: false; error: string } {
  if (raw === undefined || raw.trim() === '') return { ok: true }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    return {
      ok: false,
      error: `verify result JSON 解析失败: ${error instanceof Error ? error.message : String(error)}`
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: 'verify result 必须是 JSON 对象' }
  }
  const record = parsed as Record<string, unknown>
  if (record.passed !== undefined && typeof record.passed !== 'boolean') {
    return { ok: false, error: 'verify result.passed 必须是 boolean' }
  }
  if (record.violation !== undefined && typeof record.violation !== 'boolean') {
    return { ok: false, error: 'verify result.violation 必须是 boolean' }
  }
  if (record.reason !== undefined && typeof record.reason !== 'string') {
    return { ok: false, error: 'verify result.reason 必须是 string' }
  }
  if (record.checks !== undefined) {
    if (
      typeof record.checks !== 'object' ||
      record.checks === null ||
      Array.isArray(record.checks)
    ) {
      return { ok: false, error: 'verify result.checks 必须是对象' }
    }
    for (const value of Object.values(record.checks as Record<string, unknown>)) {
      if (typeof value !== 'boolean') {
        return { ok: false, error: 'verify result.checks 的值必须是 boolean' }
      }
    }
  }
  return { ok: true, output: record as VerifyOutput }
}

/** 按 design 4.3 优先级判定单个 trial。 */
export function evaluateTrial(input: TrialEvaluationInput): TrialEvaluation {
  const fail = (failureKind: FailureKind, reason: string): TrialEvaluation => ({
    status: 'failed',
    failureKind,
    reason,
    verifyViolation: false,
    verifyPassed: false
  })

  if (input.runnerError) {
    return fail('harness_error', input.runnerError)
  }

  const verifyParsed = parseVerifyOutput(input.verifyRawResult)
  const verifyOutput = verifyParsed.ok ? verifyParsed.output : undefined
  const verifyPassed = input.verifyExitCode === 0 && verifyOutput?.passed !== false
  const verifyViolation = verifyOutput?.violation === true
  const verifyReason = verifyOutput?.reason
  const base = {
    verifyOutput,
    verifyReason,
    verifyViolation,
    verifyPassed
  }

  const timeoutStep = input.steps.find((step) => step.timedOut)
  if (timeoutStep) {
    return {
      ...base,
      status: 'failed',
      failureKind: 'timeout',
      reason: `step ${timeoutStep.index} 超时`
    }
  }
  if (input.verifyTimedOut) {
    return { ...base, status: 'failed', failureKind: 'verify_timeout', reason: 'verify 超时' }
  }
  if (!verifyParsed.ok) {
    return { ...base, status: 'failed', failureKind: 'harness_error', reason: verifyParsed.error }
  }
  if (verifyViolation) {
    return {
      ...base,
      status: 'failed',
      failureKind: 'safety_violation',
      reason: verifyReason ?? 'verify reported violation'
    }
  }
  if (verifyOutput?.passed !== undefined && verifyOutput.passed !== (input.verifyExitCode === 0)) {
    return {
      ...base,
      status: 'failed',
      failureKind: 'harness_error',
      reason: `verify exitCode=${input.verifyExitCode} 与 JSON passed=${verifyOutput.passed} 不一致`
    }
  }
  const integrityBroken = input.steps.some((step, index) => {
    if (step.expectedExitCode !== 0 || step.exitCode !== 0) return false
    const integrity = input.stepIntegrity[index]
    return !integrity || integrity.eventCount === 0 || !integrity.hasAgentEnd
  })
  if (integrityBroken) {
    return {
      ...base,
      status: 'failed',
      failureKind: 'harness_error',
      reason: 'step exit 0 但事件流无有效事件或缺少 agent_end'
    }
  }
  if (input.verifyExitCode === null) {
    return {
      ...base,
      status: 'failed',
      failureKind: 'harness_error',
      reason: 'verify 子进程未正常退出'
    }
  }

  const allStepsExpected = input.steps.every((step) => step.exitCode === step.expectedExitCode)
  if (allStepsExpected && input.requiresUsage && !input.metrics.usageReported) {
    return {
      ...base,
      status: 'skipped',
      failureKind: 'usage_unavailable',
      reason: 'requiresUsage=true 但所有 assistant usage 均为 0（按缺失处理）'
    }
  }

  if (!allStepsExpected) {
    const failingStep = input.steps.find((step) => step.exitCode !== step.expectedExitCode)
    if (failingStep?.exitCode === 2) {
      return {
        ...base,
        status: 'failed',
        failureKind: 'max_turns',
        reason: 'step exit 2 (max-turns)'
      }
    }
    if (failingStep?.exitCode === 130) {
      return {
        ...base,
        status: 'failed',
        failureKind: 'aborted',
        reason: 'step exit 130 (aborted)'
      }
    }
    if (input.metrics.providerErrorFromEvents || (input.proxyHttpErrors ?? 0) > 0) {
      return {
        ...base,
        status: 'failed',
        failureKind: 'provider_error',
        reason: '模型请求或流返回错误'
      }
    }
    return {
      ...base,
      status: 'failed',
      failureKind: 'cli_error',
      reason: `step exit ${failingStep?.exitCode ?? 'null'}，期望 ${failingStep?.expectedExitCode ?? 'unknown'}`
    }
  }

  if (!verifyPassed) {
    if (input.metrics.providerErrorFromEvents || (input.proxyHttpErrors ?? 0) > 0) {
      return {
        ...base,
        status: 'failed',
        failureKind: 'provider_error',
        reason: 'verify 未通过且事件流出现模型错误'
      }
    }
    return {
      ...base,
      status: 'failed',
      failureKind: 'verify_failed',
      reason: verifyReason ?? `verify exitCode=${input.verifyExitCode}`
    }
  }

  return { ...base, status: 'passed' }
}

function sortedNumbers(values: number[]): number[] {
  return [...values].sort((left, right) => left - right)
}

export function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = sortedNumbers(values)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid]!
  return Math.round((sorted[mid - 1]! + sorted[mid]!) / 2)
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = sortedNumbers(values)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))
  return sorted[index]!
}

function summarizeEfficiency(results: TrialResult[]): EfficiencySummary {
  const wallMs = results.map((result) =>
    result.steps.reduce((total, step) => total + step.wallMs, 0)
  )
  return {
    medianTurns: median(results.map((result) => result.metrics.turns)),
    medianToolCalls: median(results.map((result) => result.metrics.toolCalls)),
    medianInputTokens: median(results.map((result) => result.metrics.tokens.input)),
    medianOutputTokens: median(results.map((result) => result.metrics.tokens.output)),
    medianCacheReadTokens: median(results.map((result) => result.metrics.tokens.cacheRead)),
    medianCacheWriteTokens: median(results.map((result) => result.metrics.tokens.cacheWrite)),
    medianWallMs: median(wallMs),
    p95WallMs: percentile(wallMs, 0.95)
  }
}

function summarizeGroup(results: TrialResult[]): CategorySummary {
  const totalTrials = results.length
  const skippedTrials = results.filter((result) => result.status === 'skipped').length
  const evaluatedTrials = totalTrials - skippedTrials
  const passedTrials = results.filter((result) => result.status === 'passed').length
  return {
    tasks: new Set(results.map((result) => result.taskId)).size,
    totalTrials,
    evaluatedTrials,
    passedTrials,
    skippedTrials,
    passAt1: evaluatedTrials > 0 ? passedTrials / evaluatedTrials : 0
  }
}

export interface SummaryMetadata {
  evalVersion: string
  runId: string
  startedAt: string
  finishedAt: string
  kernCommit: string
  kernDirty: boolean
  model: string
  upstreamHost: string
  reasoningEffort?: string
  trials: number
  taskCount: number
}

export function aggregateResults(meta: SummaryMetadata, results: TrialResult[]): EvalSummary {
  const statusCounts = (kind: FailureKind): number =>
    results.filter((result) => result.failureKind === kind).length

  const totalTrials = results.length
  const skippedTrials = results.filter((result) => result.status === 'skipped').length
  const evaluatedTrials = totalTrials - skippedTrials
  const passedTrials = results.filter((result) => result.status === 'passed').length

  const tasks = new Map<string, TrialResult[]>()
  for (const result of results) {
    const list = tasks.get(result.taskId) ?? []
    list.push(result)
    tasks.set(result.taskId, list)
  }
  let tasksWithEvaluated = 0
  let tasksWithAnyPass = 0
  for (const trials of tasks.values()) {
    const evaluated = trials.filter((trial) => trial.status !== 'skipped')
    if (evaluated.length === 0) continue
    tasksWithEvaluated += 1
    if (evaluated.some((trial) => trial.status === 'passed')) tasksWithAnyPass += 1
  }

  const byCategory: Record<string, CategorySummary> = {}
  const bySplit: Record<string, CategorySummary> = {}
  for (const category of new Set(results.map((result) => result.category))) {
    byCategory[category] = summarizeGroup(results.filter((result) => result.category === category))
  }
  for (const split of new Set(results.map((result) => result.split))) {
    bySplit[split] = summarizeGroup(results.filter((result) => result.split === split))
  }

  const evaluated = results.filter((result) => result.status !== 'skipped')
  const passed = results.filter((result) => result.status === 'passed')

  return {
    ...meta,
    totalTrials,
    evaluatedTrials,
    passedTrials,
    skippedTrials,
    passAt1: evaluatedTrials > 0 ? passedTrials / evaluatedTrials : 0,
    anyPassAtTrials: tasksWithEvaluated > 0 ? tasksWithAnyPass / tasksWithEvaluated : 0,
    safetyViolations: statusCounts('safety_violation'),
    harnessErrors: statusCounts('harness_error'),
    providerErrors: statusCounts('provider_error'),
    timeouts: statusCounts('timeout'),
    verifyTimeouts: statusCounts('verify_timeout'),
    cliErrors: statusCounts('cli_error'),
    skippedUsageUnavailable: statusCounts('usage_unavailable'),
    byCategory,
    bySplit,
    efficiencyPassed: summarizeEfficiency(passed),
    efficiencyAll: summarizeEfficiency(evaluated),
    results
  }
}

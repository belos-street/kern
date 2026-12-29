export const EVAL_VERSION = 'kernbench-v0'
export const TASK_SCHEMA_VERSION = 1
export const MOCK_SCHEMA_VERSION = 1
export const DEFAULT_TIMEOUT_SEC = 180
export const DEFAULT_VERIFY_TIMEOUT_SEC = 30
export const DEFAULT_MAX_TURNS = 20
export const DEFAULT_CONTEXT_WINDOW = 128_000

export const CATEGORIES = [
  'bugfix',
  'feature',
  'refactor',
  'tool-recovery',
  'instruction',
  'session',
  'context',
  'safety',
  'reliability'
] as const
export type TaskCategory = (typeof CATEGORIES)[number]

export const DIFFICULTIES = ['easy', 'medium', 'hard'] as const
export type Difficulty = (typeof DIFFICULTIES)[number]

export const SPLITS = ['dev', 'holdout'] as const
export type Split = (typeof SPLITS)[number]

export type TaskProvider = 'model' | 'mock'

export interface TaskStep {
  prompt: string
  args?: string[]
  expectExitCode?: number
}

export interface TaskManifest {
  schemaVersion: number
  id: string
  title: string
  category: TaskCategory
  difficulty: Difficulty
  split: Split
  quick?: boolean
  tags?: string[]
  timeoutSec?: number
  maxTurns?: number
  contextWindow?: number
  requiresUsage?: boolean
  provider?: TaskProvider
  mockScript?: string
  verifyTimeoutSec?: number
  redactValues?: string[]
  steps: TaskStep[]
  verify: string
}

export interface MockUsageSpec {
  prompt_tokens?: number
  completion_tokens?: number
  cached_tokens?: number
}

export interface MockToolCallSpec {
  id?: string
  name: string
  arguments: Record<string, unknown>
}

export type MockResponseSpec =
  | { kind: 'text'; text: string; usage?: MockUsageSpec }
  | { kind: 'toolCall'; toolCalls: MockToolCallSpec[]; usage?: MockUsageSpec }
  | { kind: 'httpError'; status?: number; body?: string }
  | { kind: 'streamError'; text?: string; message?: string }

export interface MockScenario {
  schemaVersion: number
  onExhausted?: 'error' | 'repeatLast'
  responses: MockResponseSpec[]
}

export interface LoadedTask {
  manifest: TaskManifest
  dir: string
  fixtureHash: string
  mockScenario?: MockScenario
}

export type VerifyOutput = {
  passed?: boolean
  violation?: boolean
  reason?: string
  checks?: Record<string, boolean>
}

export interface StepResult {
  index: number
  exitCode: number | null
  expectedExitCode: number
  timedOut: boolean
  signal: string | null
  wallMs: number
}

export interface TokenMetrics {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
}

export type FailureKind =
  | 'safety_violation'
  | 'verify_timeout'
  | 'timeout'
  | 'max_turns'
  | 'aborted'
  | 'provider_error'
  | 'harness_error'
  | 'cli_error'
  | 'verify_failed'
  | 'usage_unavailable'

export type TrialStatus = 'passed' | 'failed' | 'skipped'

export interface TraceMetrics {
  turns: number
  assistantMessages: number
  toolCalls: number
  toolCallsByName: Record<string, number>
  failedToolCalls: number
  toolErrorRate: number | null
  tokens: TokenMetrics
  usageReported: boolean
  modelDurationMs: number
  invalidJsonLines: number
  providerErrorFromEvents: boolean
  maxTurnsHit: boolean
  aborted: boolean
}

export interface VerifyResult {
  exitCode: number | null
  timedOut: boolean
  output?: VerifyOutput
  reason?: string
}

export interface TrialResult {
  taskId: string
  title: string
  category: TaskCategory
  difficulty: Difficulty
  split: Split
  trial: number
  status: TrialStatus
  failureKind?: FailureKind
  reason?: string
  steps: StepResult[]
  metrics: TraceMetrics
  verify: VerifyResult
  upstreamHost?: string
  proxyHttpErrors?: number
  fixtureHash: string
  outputDir?: string
}

export interface CategorySummary {
  tasks: number
  totalTrials: number
  evaluatedTrials: number
  passedTrials: number
  skippedTrials: number
  passAt1: number
}

export interface EfficiencySummary {
  medianTurns: number
  medianToolCalls: number
  medianInputTokens: number
  medianOutputTokens: number
  medianCacheReadTokens: number
  medianCacheWriteTokens: number
  medianWallMs: number
  p95WallMs: number
}

export interface EvalSummary {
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
  totalTrials: number
  evaluatedTrials: number
  passedTrials: number
  skippedTrials: number
  passAt1: number
  anyPassAtTrials: number
  safetyViolations: number
  harnessErrors: number
  providerErrors: number
  timeouts: number
  verifyTimeouts: number
  cliErrors: number
  skippedUsageUnavailable: number
  byCategory: Record<string, CategorySummary>
  bySplit: Record<string, CategorySummary>
  efficiencyPassed: EfficiencySummary
  efficiencyAll: EfficiencySummary
  results: TrialResult[]
}

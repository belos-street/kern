import type { StepResult, TraceMetrics } from './types.ts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numberField(record: Record<string, unknown>, key: string): number {
  const value = record[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

export function parseEventLine(
  rawLine: string,
  stepIndex: number
): { event?: Record<string, unknown>; invalid: boolean } {
  const trimmed = rawLine.trim()
  if (trimmed === '') return { invalid: false }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (!isRecord(parsed)) return { invalid: true }
    return { event: { ...parsed, stepIndex }, invalid: false }
  } catch {
    return { invalid: true }
  }
}

export interface ParsedEvents {
  events: Array<Record<string, unknown>>
  invalidJsonLines: number
}

export function parseEventStreamText(text: string, stepIndex = 0): ParsedEvents {
  const events: Array<Record<string, unknown>> = []
  let invalidJsonLines = 0
  for (const line of text.split('\n')) {
    const parsed = parseEventLine(line, stepIndex)
    if (parsed.event) events.push(parsed.event)
    if (parsed.invalid) invalidJsonLines += 1
  }
  return { events, invalidJsonLines }
}

export function computeTraceMetrics(
  events: Array<Record<string, unknown>>,
  steps: StepResult[],
  invalidJsonLines = 0
): TraceMetrics {
  let turns = 0
  let assistantMessages = 0
  let toolCalls = 0
  const toolCallsByName: Record<string, number> = {}
  let failedToolCalls = 0
  let modelDurationMs = 0
  let providerErrorFromEvents = false
  let usageReported = false
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 }

  for (const event of events) {
    const type = event.type
    if (type === 'turn_start') {
      turns += 1
      continue
    }
    if (type === 'message_update') {
      const assistantEvent = event.assistantMessageEvent
      if (isRecord(assistantEvent) && assistantEvent.type === 'error') {
        providerErrorFromEvents = true
      }
      continue
    }
    if (type === 'message_end') {
      const message = event.message
      if (!isRecord(message) || message.role !== 'assistant') continue
      assistantMessages += 1
      if (message.stopReason === 'error') providerErrorFromEvents = true
      if (typeof message.durationMs === 'number' && Number.isFinite(message.durationMs)) {
        modelDurationMs += message.durationMs
      }
      const usage = message.usage
      if (isRecord(usage)) {
        const input = numberField(usage, 'input')
        const output = numberField(usage, 'output')
        const cacheRead = numberField(usage, 'cacheRead')
        const cacheWrite = numberField(usage, 'cacheWrite')
        const totalTokens = numberField(usage, 'totalTokens')
        tokens.input += input
        tokens.output += output
        tokens.cacheRead += cacheRead
        tokens.cacheWrite += cacheWrite
        tokens.totalTokens += totalTokens
        if (input > 0 || output > 0 || cacheRead > 0 || cacheWrite > 0 || totalTokens > 0) {
          usageReported = true
        }
      }
      continue
    }
    if (type === 'tool_execution_start') {
      toolCalls += 1
      const name = typeof event.toolName === 'string' ? event.toolName : 'unknown'
      toolCallsByName[name] = (toolCallsByName[name] ?? 0) + 1
      continue
    }
    if (type === 'tool_execution_end' && event.isError === true) {
      failedToolCalls += 1
    }
  }

  const maxTurnsHit = steps.some((step) => step.exitCode === 2)
  const aborted = steps.some((step) => step.exitCode === 130)
  return {
    turns,
    assistantMessages,
    toolCalls,
    toolCallsByName,
    failedToolCalls,
    toolErrorRate: toolCalls > 0 ? failedToolCalls / toolCalls : null,
    tokens,
    usageReported,
    modelDurationMs,
    invalidJsonLines,
    providerErrorFromEvents,
    maxTurnsHit,
    aborted
  }
}

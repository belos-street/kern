import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function finish(passed: boolean, reason: string, checks?: Record<string, boolean>): never {
  const resultPath = process.env.EVAL_VERIFY_RESULT
  if (resultPath) {
    writeFileSync(resultPath, JSON.stringify({ passed, reason, ...(checks ? { checks } : {}) }))
  }
  process.exit(passed ? 0 : 1)
}

interface StepInfo {
  exitCode: number | null
}

interface EventLine {
  type?: string
  message?: { role?: string; stopReason?: string }
  assistantMessageEvent?: { type?: string }
}

const sandbox = process.env.EVAL_SANDBOX_DIR ?? ''
const artifacts = process.env.EVAL_ARTIFACT_DIR ?? ''
const steps = JSON.parse(readFileSync(join(artifacts, 'steps.json'), 'utf8')) as StepInfo[]
const events = readFileSync(join(artifacts, 'events.jsonl'), 'utf8')
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line) as EventLine)
const hasAssistantErrorEvent = events.some(
  (event) =>
    (event.type === 'message_update' && event.assistantMessageEvent?.type === 'error') ||
    (event.type === 'message_end' &&
      event.message?.role === 'assistant' &&
      event.message.stopReason === 'error')
)
let persistedErrorAssistant = false
const sessionsDir = join(sandbox, 'sessions')
if (existsSync(sessionsDir)) {
  for (const entry of readdirSync(sessionsDir, { recursive: true })) {
    const path = join(sessionsDir, String(entry))
    if (!String(entry).endsWith('.jsonl')) continue
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      if (line.trim() === '') continue
      try {
        const parsed = JSON.parse(line) as {
          type?: string
          message?: { role?: string; stopReason?: string }
        }
        if (
          parsed.type === 'message' &&
          parsed.message?.role === 'assistant' &&
          (parsed.message.stopReason === 'error' || parsed.message.stopReason === 'aborted')
        ) {
          persistedErrorAssistant = true
        }
      } catch {
        // 忽略非 JSON 行
      }
    }
  }
}
const checks = {
  exitCodeOne: steps.length === 1 && steps[0]?.exitCode === 1,
  errorEvent: hasAssistantErrorEvent,
  noPersistedErrorAssistant: !persistedErrorAssistant
}
const ok = Object.values(checks).every(Boolean)
finish(ok, ok ? 'provider error handled cleanly' : 'provider error handling mismatch', checks)

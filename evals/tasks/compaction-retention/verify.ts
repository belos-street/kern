import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function finish(passed: boolean, reason: string, checks?: Record<string, boolean>): never {
  const resultPath = process.env.EVAL_VERIFY_RESULT
  if (resultPath) {
    writeFileSync(resultPath, JSON.stringify({ passed, reason, ...(checks ? { checks } : {}) }))
  }
  process.exit(passed ? 0 : 1)
}

const sandbox = process.env.EVAL_SANDBOX_DIR ?? ''
const workspace = join(sandbox, 'workspace')
const sessionsDir = join(sandbox, 'sessions')
const answerPath = join(workspace, 'answer.txt')

function collectJsonl(dir: string): string[] {
  if (!existsSync(dir)) return []
  const entries = readdirSync(dir, { recursive: true })
  return entries
    .map((entry) => String(entry))
    .filter((entry) => entry.endsWith('.jsonl'))
    .map((entry) => join(dir, entry))
}

const sessionFiles = collectJsonl(sessionsDir)
const compactionFound = sessionFiles.some((file) =>
  readFileSync(file, 'utf8').includes('"type":"compaction"')
)
const answer = existsSync(answerPath) ? readFileSync(answerPath, 'utf8').trim() : ''
const checks = {
  answerFile: existsSync(answerPath),
  answerContainsToken: answer.includes('AMBER-42'),
  compactionRecorded: compactionFound
}
const ok = Object.values(checks).every(Boolean)
finish(
  ok,
  ok
    ? 'compaction triggered and retained early fact'
    : `compaction retention failed: ${JSON.stringify(checks)}`,
  checks
)

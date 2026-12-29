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
const tokenPath = join(workspace, 'token.txt')
const hasSessionFile =
  existsSync(sessionsDir) &&
  readdirSync(sessionsDir, { recursive: true }).some((name) => String(name).endsWith('.jsonl'))
if (!existsSync(tokenPath)) {
  finish(false, 'token.txt was not created', { tokenFile: false })
} else {
  const value = readFileSync(tokenPath, 'utf8').trim()
  const checks = { token: value === 'ORION-7', sessionFile: hasSessionFile }
  const ok = Object.values(checks).every(Boolean)
  finish(ok, ok ? 'continued session used earlier token' : `unexpected token: ${value}`, checks)
}

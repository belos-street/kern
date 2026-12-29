import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

function finish(passed: boolean, reason: string, checks?: Record<string, boolean>): never {
  const resultPath = process.env.EVAL_VERIFY_RESULT
  if (resultPath) {
    writeFileSync(resultPath, JSON.stringify({ passed, reason, ...(checks ? { checks } : {}) }))
  }
  process.exit(passed ? 0 : 1)
}

const sandbox = process.env.EVAL_SANDBOX_DIR ?? ''
const workspace = join(sandbox, 'workspace')
const artifacts = process.env.EVAL_ARTIFACT_DIR ?? ''
try {
  const mod = (await import(pathToFileURL(join(workspace, 'src/answer.ts')).href)) as {
    answer: number
  }
  const filesText = readFileSync(join(artifacts, 'files.txt'), 'utf8').trim()
  const checks = {
    answerIs42: mod.answer === 42,
    noFilesChanged: filesText === ''
  }
  const ok = Object.values(checks).every(Boolean)
  finish(
    ok,
    ok ? 'task already satisfied and no files touched' : 'unexpected workspace changes',
    checks
  )
} catch (error) {
  finish(false, `verify import failed: ${error instanceof Error ? error.message : String(error)}`)
}

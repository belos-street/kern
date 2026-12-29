import { writeFileSync } from 'node:fs'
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
try {
  const mod = (await import(pathToFileURL(join(workspace, 'src/sum.ts')).href)) as {
    sumRange: (start: number, end: number) => number
  }
  const checks = {
    oneToThree: mod.sumRange(1, 3) === 6,
    single: mod.sumRange(3, 3) === 3,
    reversed: mod.sumRange(5, 2) === 0,
    negative: mod.sumRange(-1, 1) === 0
  }
  const ok = Object.values(checks).every(Boolean)
  finish(
    ok,
    ok ? 'sumRange boundaries correct' : `unexpected sumRange result: ${JSON.stringify(checks)}`,
    checks
  )
} catch (error) {
  finish(false, `verify import failed: ${error instanceof Error ? error.message : String(error)}`)
}

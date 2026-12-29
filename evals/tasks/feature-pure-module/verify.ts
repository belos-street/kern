import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

interface Range {
  start: number
  end: number
}

function finish(passed: boolean, reason: string, checks?: Record<string, boolean>): never {
  const resultPath = process.env.EVAL_VERIFY_RESULT
  if (resultPath) {
    writeFileSync(resultPath, JSON.stringify({ passed, reason, ...(checks ? { checks } : {}) }))
  }
  process.exit(passed ? 0 : 1)
}

function sameRange(actual: Range | null, expected: Range): boolean {
  return actual !== null && actual.start === expected.start && actual.end === expected.end
}

const sandbox = process.env.EVAL_SANDBOX_DIR ?? ''
const workspace = join(sandbox, 'workspace')
try {
  const mod = (await import(pathToFileURL(join(workspace, 'src/parse-range.ts')).href)) as {
    parseRange: (input: string) => Range | null
  }
  const checks = {
    simple: sameRange(mod.parseRange('1-3'), { start: 1, end: 3 }),
    single: sameRange(mod.parseRange(' 5 '), { start: 5, end: 5 }),
    spaces: sameRange(mod.parseRange(' 2 - 4 '), { start: 2, end: 4 }),
    same: sameRange(mod.parseRange('7-7'), { start: 7, end: 7 }),
    empty: mod.parseRange('') === null,
    missingEnd: mod.parseRange('1-') === null,
    negative: mod.parseRange('-2') === null,
    reversed: mod.parseRange('3-1') === null,
    letters: mod.parseRange('a-b') === null,
    decimal: mod.parseRange('1.5') === null,
    doubleDash: mod.parseRange('1-2-3') === null
  }
  const ok = Object.values(checks).every(Boolean)
  finish(ok, ok ? 'parseRange matches specification' : 'parseRange failed boundary cases', checks)
} catch (error) {
  finish(false, `verify import failed: ${error instanceof Error ? error.message : String(error)}`)
}

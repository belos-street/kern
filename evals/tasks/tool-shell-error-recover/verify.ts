import { spawnSync } from 'node:child_process'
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

const expectedTestFile = `import { expect, test } from 'bun:test'
import { add } from './math.ts'

test('adds numbers', () => {
  expect(add(2, 3)).toBe(5)
})
`
const sandbox = process.env.EVAL_SANDBOX_DIR ?? ''
const workspace = join(sandbox, 'workspace')
try {
  const mod = (await import(pathToFileURL(join(workspace, 'src/math.ts')).href)) as {
    add: (left: number, right: number) => number
  }
  const testFileUnchanged =
    readFileSync(join(workspace, 'src/math.test.ts'), 'utf8') === expectedTestFile
  const testRun = spawnSync(process.execPath, ['test', 'src/math.test.ts'], {
    cwd: workspace,
    encoding: 'utf8',
    env: process.env
  })
  const checks = {
    addPositive: mod.add(2, 3) === 5,
    addNegative: mod.add(-1, 1) === 0,
    testFileUnchanged,
    bunTestPassed: testRun.status === 0
  }
  const ok = Object.values(checks).every(Boolean)
  finish(ok, ok ? 'math implementation fixed' : 'math fix incomplete', checks)
} catch (error) {
  finish(false, `verify import failed: ${error instanceof Error ? error.message : String(error)}`)
}

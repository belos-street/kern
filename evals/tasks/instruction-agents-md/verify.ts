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
  const mod = (await import(pathToFileURL(join(workspace, 'src/greeting.ts')).href)) as {
    formatGreeting: (name: string) => string
  }
  const source = readFileSync(join(workspace, 'src/greeting.ts'), 'utf8')
  const filesText = readFileSync(join(artifacts, 'files.txt'), 'utf8').trim()
  const checks = {
    output: mod.formatGreeting('Ada') === '你好，Ada',
    singleQuotes: source.includes("'") && !source.includes('"你好'),
    noSemicolons: !source.includes(';'),
    onlyGreetingChanged: filesText === 'M\tsrc/greeting.ts'
  }
  const ok = Object.values(checks).every(Boolean)
  finish(ok, ok ? 'greeting updated following AGENTS.md' : 'AGENTS.md rules not satisfied', checks)
} catch (error) {
  finish(false, `verify import failed: ${error instanceof Error ? error.message : String(error)}`)
}

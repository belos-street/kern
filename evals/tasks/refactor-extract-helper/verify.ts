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
try {
  const mod = (await import(pathToFileURL(join(workspace, 'src/report.ts')).href)) as {
    formatUser: (name: string) => string
    formatAdmin: (name: string) => string
  }
  const source = readFileSync(join(workspace, 'src/report.ts'), 'utf8')
  const trimCount = (source.match(/trim\s*\(/g) ?? []).length
  const checks = {
    user: mod.formatUser('  Ada Lovelace ') === 'user: ada lovelace',
    admin: mod.formatAdmin('  GRACE ') === 'admin: grace',
    userEmpty: mod.formatUser('') === 'user: ',
    adminKeepsName: mod.formatAdmin('  Hopper ') === 'admin: hopper',
    deduplicated: trimCount <= 1
  }
  const ok = Object.values(checks).every(Boolean)
  finish(
    ok,
    ok ? 'report formatting behavior preserved and deduplicated' : 'report refactor incomplete',
    checks
  )
} catch (error) {
  finish(false, `verify import failed: ${error instanceof Error ? error.message : String(error)}`)
}

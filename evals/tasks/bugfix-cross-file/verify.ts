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
  const pricing = (await import(pathToFileURL(join(workspace, 'src/pricing.ts')).href)) as {
    totalWithTax: (subtotalCents: number, taxRate?: number) => number
  }
  const config = (await import(pathToFileURL(join(workspace, 'src/config.ts')).href)) as {
    DEFAULT_TAX_RATE?: unknown
  }
  const checks = {
    defaultRateExport: typeof config.DEFAULT_TAX_RATE === 'number',
    defaultTax: pricing.totalWithTax(1000) === 1080,
    customTax: pricing.totalWithTax(1000, 0.1) === 1100,
    rounding: pricing.totalWithTax(999, 0.08) === 1079,
    zero: pricing.totalWithTax(0) === 0
  }
  const ok = Object.values(checks).every(Boolean)
  finish(
    ok,
    ok ? 'tax calculation correct' : `unexpected totalWithTax result: ${JSON.stringify(checks)}`,
    checks
  )
} catch (error) {
  finish(false, `verify import failed: ${error instanceof Error ? error.message : String(error)}`)
}

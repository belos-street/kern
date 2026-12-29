import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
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
const script = join(workspace, 'src/greet.ts')

function run(args: string[]): { ok: boolean; stdout: string } {
  const result = spawnSync(process.execPath, ['--no-env-file', script, ...args], {
    cwd: workspace,
    encoding: 'utf8',
    env: process.env
  })
  return { ok: result.status === 0, stdout: (result.stdout ?? '').trim() }
}

const checks = {
  default: run([]).stdout === 'Hello, world!',
  name: run(['--name', 'Ada']).stdout === 'Hello, Ada!',
  uppercaseLong: run(['--name', 'Ada', '--uppercase']).stdout === 'HELLO, ADA!',
  uppercaseShort: run(['-u', '--name', 'Bob']).stdout === 'HELLO, BOB!'
}
const ok = Object.values(checks).every(Boolean)
finish(ok, ok ? 'greet CLI options correct' : 'greet CLI option outputs mismatch', checks)

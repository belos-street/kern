/** 全套验收门禁（跨平台，避免 shell && 差异）：bun run check */
import { spawnSync } from 'node:child_process'

const steps: Array<[string, string[]]> = [
  ['bun', ['run', 'typecheck']],
  ['bun', ['test', 'src', 'examples', '--path-ignore-patterns=spikes', '--pass-with-no-tests']],
  ['bun', ['run', 'lint']],
  ['bun', ['run', 'format:check']],
  ['bun', ['run', 'check:core']]
]

let failed = false
for (const [cmd, args] of steps) {
  console.log(`\n=== ${cmd} ${args.join(' ')} ===`)
  const result = spawnSync(cmd, args, { stdio: 'inherit', shell: true })
  if (result.status !== 0) failed = true
}
if (failed) {
  console.error('\nCHECKS FAILED')
  process.exit(1)
}
console.log('\nALL CHECKS PASS')

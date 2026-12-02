// 依次运行全部 demo，汇总退出码。运行：bun run run-all.ts
const demos = [
  '01-sse-tool-aggregation.ts',
  '02-sandbox-l1.ts',
  '03-compaction-pairs.ts',
  '04-protocol-probes.ts',
  '05-thread-lock.ts'
]

let failed = 0
for (const demo of demos) {
  console.log(`\n########## ${demo} ##########`)
  const proc = Bun.spawnSync(['bun', 'run', demo], {
    cwd: import.meta.dir,
    stdout: 'inherit',
    stderr: 'inherit'
  })
  if (proc.exitCode !== 0) {
    failed += 1
    console.log(`>>> ${demo} EXIT ${proc.exitCode}`)
  }
}
console.log(`\n========== ${demos.length - failed}/${demos.length} demos ok ==========`)
process.exit(failed > 0 ? 1 : 0)

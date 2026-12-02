/**
 * 硬性度量门禁（design 08 §6）：
 * 1. import 边界：core 不 import plugin / harness / server / tools / examples。
 * 2. LOC：core 文件 ≤ 10、总 LOC ≤ 1800、单文件目标 ≤ 300（类型与注释计入，测试不计）。
 * 运行：bun run scripts/check-core.ts
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const coreDir = 'src/core'
const coreFiles = readdirSync(coreDir)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .map((f) => join(coreDir, f))
coreFiles.push('src/index.ts')

const FORBIDDEN = /from\s+['"](?:\.\.\/|@\/)(plugins|harness|server|tools|examples)/
let total = 0
let ok = true

// 负向 fixture：别名写法必须被拦截，否则门禁有洞
if (!FORBIDDEN.test("import x from '@/plugins/model-openai.ts'")) {
  console.error('FAIL: boundary regex does not catch @/ alias')
  process.exit(1)
}

for (const file of coreFiles) {
  const text = readFileSync(file, 'utf8')
  const lines = text.split('\n').filter((l) => l.trim().length > 0).length
  total += lines
  const flag = lines > 300 ? '  (>300 target)' : ''
  console.log(`${file.padEnd(28)} ${lines}${flag}`)
  const bad = FORBIDDEN.exec(text)
  if (bad !== null) {
    console.error(`  BOUNDARY VIOLATION: ${bad[0]}`)
    ok = false
  }
}

console.log(`\ncore: ${coreFiles.length} files, ${total} LOC`)
if (coreFiles.length > 10) {
  console.error(`FAIL: file count ${coreFiles.length} > 10`)
  ok = false
}
if (total > 1800) {
  console.error(`FAIL: total LOC ${total} > 1800`)
  ok = false
}
if (!ok) process.exit(1)
console.log('PASS: import boundary + LOC gate')

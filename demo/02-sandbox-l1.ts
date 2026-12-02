// Demo 02 — 验证 doc/07 §3：L1 沙箱（Bun 子进程）在 Windows 上的可行性。
// spike 完全没有沙箱测试；07 §6 把「Windows shell / 进程树 kill / 信号」列为开放问题。
// 本脚本按文档草图实现 execCode，并在本机（Windows）实证：
//   1. 正常执行：exitCode / stdout / stderr / durationMs
//   2. 超时强杀：timedOut=true, killed=true（killed 与业务失败正交）
//   3. killTree：孙进程一并回收（taskkill /T /F）
//   4. minimalEnv：密钥不透传，PATH 保留
//   5. cwd 边界：../ 逃逸与根外绝对路径拒绝（SandboxPathError）
//   6. abort 联动：killed=true 且快速返回
//   7. 双管道并行消费：stdout/stderr 各 128KB 不死锁，截断后继续 drain
//   8. finally 清理：临时文件删除、abort listener 移除
//   9. pre-aborted signal：spawn 前短路（M-04，已 aborted 的 signal 不触发 listener）
// 运行：bun run 02-sandbox-l1.ts

import { spawnSync } from 'bun'
import {
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  existsSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { getEventListeners } from 'node:events'

interface SandboxOptions {
  cwd: string
  timeoutMs: number
  signal?: AbortSignal
  env?: Record<string, string>
  maxOutputBytes?: number
  killTree?: boolean
  onStdout?: (chunk: string) => void
  onStderr?: (chunk: string) => void
}

interface ExecResult {
  exitCode: number | null
  stdout: string
  stderr: string
  durationMs: number
  timedOut: boolean
  killed: boolean
  entryPath: string // demo 扩展：供清理断言
}

class SandboxPathError extends Error {
  override readonly name = 'SandboxPathError'
}

const isWindows = process.platform === 'win32'

function normalizePath(p: string): string {
  const real = realpathSync(resolve(p))
  return isWindows ? real.toLowerCase() : real
}

function resolveWithinRoot(cwd: string, root: string): string {
  // 先拒绝原始 '..' 段（path.resolve 会预先归一化 '..'，必须在归一化前检查）
  if (cwd.split(/[\\/]/).includes('..')) {
    throw new SandboxPathError(`cwd contains '..': ${cwd}`)
  }
  // Windows 短路径（ADMINI~1）与长路径必须经 realpath 归一后再比较；
  // 不存在的 cwd 不是「真实路径」，直接拒绝
  let resolved: string
  try {
    resolved = normalizePath(cwd)
  } catch {
    throw new SandboxPathError(`cwd not a real path: ${cwd}`)
  }
  const rootReal = normalizePath(root)
  if (resolved !== rootReal && !resolved.startsWith(rootReal + sep)) {
    throw new SandboxPathError(`cwd outside workspaceRoot: ${cwd}`)
  }
  return resolved
}

function killProcess(pid: number, killTree: boolean): void {
  if (isWindows) {
    // Windows：taskkill /T 杀进程树，/F 强制；proc.kill() 只杀直接子进程
    spawnSync(['taskkill', '/pid', String(pid), ...(killTree ? ['/T'] : []), '/F'], {
      stdout: 'ignore',
      stderr: 'ignore'
    })
  } else {
    try {
      process.kill(killTree ? -pid : pid, 'SIGKILL')
    } catch {
      // 进程已退出
    }
  }
}

// 截断后必须继续 drain，否则管道写满 → 子进程阻塞 → 死锁
async function pipeStream(
  stream: ReadableStream<Uint8Array>,
  onChunk: ((chunk: string) => void) | undefined,
  maxBytes: number
): Promise<string> {
  const decoder = new TextDecoder()
  let kept = ''
  let keptBytes = 0
  for await (const chunk of stream) {
    const text = decoder.decode(chunk, { stream: true })
    if (onChunk) onChunk(text)
    if (keptBytes < maxBytes) {
      const room = maxBytes - keptBytes
      const bytes = Buffer.byteLength(text)
      if (bytes <= room) {
        kept += text
        keptBytes += bytes
      } else {
        kept += text.slice(0, room)
        keptBytes = maxBytes
      }
    }
  }
  return kept
}

function createSandbox(workspaceRoot: string) {
  const rootReal = normalizePath(workspaceRoot)

  async function execCode(
    code: string,
    opts: SandboxOptions
  ): Promise<ExecResult> {
    const started = performance.now()
    const cwd = resolveWithinRoot(opts.cwd, rootReal)
    const entry = join(tmpdir(), `kern-demo-${randomUUID()}.ts`)
    writeFileSync(entry, code)

    // 文档 07 §3：只保留运行必需变量；密钥一律不透传
    // M-07：Windows 无 HOME，bun/git 解析 home 依赖 USERPROFILE
    const minimalEnv: Record<string, string> = {}
    for (const key of ['PATH', 'HOME', 'USERPROFILE', 'TMPDIR', 'SystemRoot', 'TEMP', 'TMP']) {
      const value = process.env[key]
      if (value !== undefined) minimalEnv[key] = value
    }

    let timer: ReturnType<typeof setTimeout> | undefined
    // M-04：已 aborted 的 signal 不会再触发 listener，必须入场检查短路
    let aborted = opts.signal?.aborted ?? false
    let timerFired = false
    let proc: ReturnType<typeof Bun.spawn> | undefined

    const onAbort = (): void => {
      aborted = true
      if (proc !== undefined) killProcess(proc.pid, opts.killTree ?? true)
    }
    opts.signal?.addEventListener('abort', onAbort)

    try {
      if (aborted) {
        // pre-aborted：不 spawn，直接返回 killed 终态（finally 仍清理）
        return {
          exitCode: null,
          stdout: '',
          stderr: '',
          durationMs: performance.now() - started,
          timedOut: false,
          killed: true,
          entryPath: entry
        }
      }
      proc = Bun.spawn(['bun', entry], {
        cwd,
        stdout: 'pipe',
        stderr: 'pipe',
        env: { ...minimalEnv, ...opts.env }
      })
      timer = setTimeout(() => {
        timerFired = true
        killProcess(proc!.pid, opts.killTree ?? true)
      }, opts.timeoutMs)
      if (aborted) onAbort()

      const maxBytes = opts.maxOutputBytes ?? 1024 * 1024
      const [stdout, stderr] = await Promise.all([
        pipeStream(proc.stdout as ReadableStream<Uint8Array>, opts.onStdout, maxBytes),
        pipeStream(proc.stderr as ReadableStream<Uint8Array>, opts.onStderr, maxBytes)
      ])
      const exitCode = await proc.exited
      return {
        exitCode,
        stdout,
        stderr,
        durationMs: performance.now() - started,
        timedOut: timerFired,
        killed: timerFired || aborted,
        entryPath: entry
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      rmSync(entry, { force: true })
    }
  }

  return { execCode }
}

function assert(cond: boolean, label: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${label}`)
  console.log(`  ok - ${label}`)
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const workspaceRoot = mkdtempSync(join(tmpdir(), 'kern-demo-ws-'))
const sandbox = createSandbox(workspaceRoot)
const base = { cwd: workspaceRoot, timeoutMs: 15_000 }

console.log(`[1] 正常执行（platform=${process.platform}）`)
const normal = await sandbox.execCode(
  'console.log(JSON.stringify({ hello: "kern" })); console.error("warn-line")',
  base
)
assert(normal.exitCode === 0, 'exitCode=0')
assert(normal.stdout.includes('"hello":"kern"'), 'stdout 聚合正确')
assert(normal.stderr.includes('warn-line'), 'stderr 聚合正确')
assert(!normal.timedOut && !normal.killed, '正常结束 killed=false')

console.log('[2] 超时强杀：timedOut / killed 与业务失败正交')
const timedOut = await sandbox.execCode('await Bun.sleep(10_000)', {
  ...base,
  timeoutMs: 400
})
assert(timedOut.timedOut, 'timedOut=true')
assert(timedOut.killed, 'killed=true')
assert(timedOut.durationMs < 3000, '超时后快速返回')
console.log(
  `  evidence - Windows 被杀进程 exitCode=${timedOut.exitCode}（文档约定 null=被 signal 杀死；Windows 实际值供 07 §6 开放问题参考）`
)

console.log('[3] killTree：孙进程一并回收')
const treeCode = `
const child = Bun.spawn(['bun', '-e', 'console.log(process.pid); await Bun.sleep(30000)'], { stdout: 'pipe' })
const reader = child.stdout.getReader()
const { value } = await reader.read()
console.log(new TextDecoder().decode(value).trim())
await Bun.sleep(30000)
`
const tree = await sandbox.execCode(treeCode, { ...base, timeoutMs: 2000 })
assert(tree.timedOut, '父进程超时被杀')
const grandPid = Number.parseInt(tree.stdout.trim().split('\n')[0] ?? '', 10)
assert(Number.isInteger(grandPid) && grandPid > 0, '拿到孙进程 PID')
await Bun.sleep(500)
assert(!isAlive(grandPid), `孙进程 ${grandPid} 已被进程树 kill 回收`)

console.log('[4] minimalEnv：密钥不透传，PATH / USERPROFILE 保留')
process.env.KERN_DEMO_SECRET = 'super-secret-value'
const envProbe = await sandbox.execCode(
  'console.log(JSON.stringify({ secret: process.env.KERN_DEMO_SECRET ?? null, hasPath: !!process.env.PATH, hasUserProfile: !!process.env.USERPROFILE }))',
  base
)
delete process.env.KERN_DEMO_SECRET
const envReport = JSON.parse(envProbe.stdout) as {
  secret: string | null
  hasPath: boolean
  hasUserProfile: boolean
}
assert(envReport.secret === null, '宿主密钥未透传子进程')
assert(envReport.hasPath, 'PATH 保留（bun 可解析）')
assert(
  !isWindows || envReport.hasUserProfile,
  'Windows USERPROFILE 保留（M-07：home 解析依赖）'
)

console.log('[5] cwd 边界：../ 逃逸与根外路径拒绝')
let pathDenied = 0
for (const bad of [`${workspaceRoot}${sep}..${sep}outside`, tmpdir()]) {
  try {
    await sandbox.execCode('console.log(1)', { ...base, cwd: bad })
  } catch (err) {
    if (err instanceof SandboxPathError) pathDenied += 1
  }
}
assert(pathDenied === 2, '两种越界 cwd 均抛 SandboxPathError')

console.log('[6] abort 联动')
const controller = new AbortController()
setTimeout(() => controller.abort(), 200)
const aborted = await sandbox.execCode('await Bun.sleep(10_000)', {
  ...base,
  timeoutMs: 15_000,
  signal: controller.signal
})
assert(aborted.killed && !aborted.timedOut, 'killed=true 且非超时')
assert(aborted.durationMs < 3000, 'abort 后快速返回')

console.log('[7] 双管道各 128KB：并行消费不死锁 + 截断后继续 drain')
const floodCode = `
const line = 'x'.repeat(1024) + '\\n'
for (let i = 0; i < 128; i++) {
  process.stdout.write(line)
  process.stderr.write(line)
}
`
const flood = await sandbox.execCode(floodCode, {
  ...base,
  timeoutMs: 10_000,
  maxOutputBytes: 4096
})
assert(flood.exitCode === 0 && !flood.killed, '子进程正常跑完（未因管道写满阻塞）')
assert(Buffer.byteLength(flood.stdout) <= 4096, 'stdout 截断到 4KB')
assert(Buffer.byteLength(flood.stderr) <= 4096, 'stderr 截断到 4KB')

console.log('[8] finally 清理：临时文件 + abort listener')
const cleanupSignal = new AbortController()
const cleanup = await sandbox.execCode('console.log("cleanup")', {
  ...base,
  signal: cleanupSignal.signal
})
assert(!existsSync(cleanup.entryPath), '临时入口文件已删除')
assert(
  getEventListeners(cleanupSignal.signal, 'abort').length === 0,
  'abort listener 已移除（无泄漏）'
)

console.log('[9] pre-aborted signal：spawn 前短路（M-04）')
const preController = new AbortController()
preController.abort()
const pre = await sandbox.execCode(
  'await Bun.sleep(5000); console.log("should-not-run")',
  { ...base, timeoutMs: 15_000, signal: preController.signal }
)
assert(pre.killed && !pre.timedOut, 'killed=true 且非超时')
assert(pre.stdout === '', '子进程未被 spawn（无输出）')
assert(pre.durationMs < 500, '短路返回，未等子进程跑满')
assert(!existsSync(pre.entryPath), '临时文件仍被清理')

rmSync(workspaceRoot, { recursive: true, force: true })
console.log('\nDEMO 02 PASS: 07 的 L1 沙箱在 Windows 可按文档实现，进程树 kill / env / cwd / 双管道 / pre-aborted 均成立')

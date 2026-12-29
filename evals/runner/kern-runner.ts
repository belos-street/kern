import { resolve } from 'node:path'
import { buildChildEnv, type SandboxHandle } from './sandbox.ts'
import { parseEventLine } from './trace.ts'
import type { TaskManifest, TaskStep } from './types.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

class CappedText {
  private chunks: Uint8Array[] = []
  private size = 0
  private readonly byteLimit: number
  truncated = false

  constructor(byteLimit: number) {
    this.byteLimit = byteLimit
  }

  append(text: string): void {
    if (text === '' || this.truncated) return
    const bytes = encoder.encode(text)
    if (this.size + bytes.length <= this.byteLimit) {
      this.chunks.push(bytes)
      this.size += bytes.length
      return
    }
    this.truncated = true
    const remaining = this.byteLimit - this.size
    if (remaining > 0) {
      this.chunks.push(bytes.subarray(0, remaining))
      this.size = this.byteLimit
    }
  }

  value(): string {
    const merged = new Uint8Array(this.size)
    let offset = 0
    for (const chunk of this.chunks) {
      merged.set(chunk, offset)
      offset += chunk.length
    }
    const text = decoder.decode(merged)
    return this.truncated ? `${text}\n[TRUNCATED at ${this.byteLimit} bytes]\n` : text
  }
}

export interface ProcessResult {
  exitCode: number | null
  signal: string | null
  timedOut: boolean
  wallMs: number
  stdout: string
  stderr: string
  stdoutTruncated: boolean
  stderrTruncated: boolean
}

interface ProcessOptions {
  command: string[]
  cwd: string
  env: Record<string, string>
  timeoutMs: number
  stdoutLimitBytes: number
  stderrLimitBytes: number
  onStdoutChunk?: (chunk: string) => void
}

function signalProcessGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal)
  } catch {
    try {
      process.kill(pid, signal)
    } catch {
      // 进程已退出
    }
  }
}

export async function runProcess(options: ProcessOptions): Promise<ProcessResult> {
  const startedAt = performance.now()
  const proc = Bun.spawn(options.command, {
    cwd: options.cwd,
    env: options.env,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    detached: true
  })

  const stdoutBuffer = new CappedText(options.stdoutLimitBytes)
  const stderrBuffer = new CappedText(options.stderrLimitBytes)
  let timedOut = false
  let killTimer: ReturnType<typeof setTimeout> | undefined

  const timeoutTimer = setTimeout(() => {
    timedOut = true
    signalProcessGroup(proc.pid, 'SIGINT')
    killTimer = setTimeout(() => {
      signalProcessGroup(proc.pid, 'SIGKILL')
    }, 5_000)
  }, options.timeoutMs)

  const readStream = async (
    stream: ReadableStream<Uint8Array>,
    buffer: CappedText,
    onChunk?: (chunk: string) => void
  ): Promise<void> => {
    const reader = stream.getReader()
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        const text = decoder.decode(value, { stream: true })
        if (text === '') continue
        buffer.append(text)
        onChunk?.(text)
      }
      const tail = decoder.decode()
      if (tail !== '') {
        buffer.append(tail)
        onChunk?.(tail)
      }
    } catch {
      // 进程被终止时流可能中断
    } finally {
      reader.releaseLock()
    }
  }

  try {
    await Promise.all([
      readStream(proc.stdout, stdoutBuffer, options.onStdoutChunk),
      readStream(proc.stderr, stderrBuffer)
    ])
    const exitCode = await proc.exited
    const signal =
      typeof (proc as { signalCode?: string | null }).signalCode === 'string'
        ? ((proc as { signalCode?: string | null }).signalCode ?? null)
        : null
    return {
      exitCode,
      signal,
      timedOut,
      wallMs: Math.round(performance.now() - startedAt),
      stdout: stdoutBuffer.value(),
      stderr: stderrBuffer.value(),
      stdoutTruncated: stdoutBuffer.truncated,
      stderrTruncated: stderrBuffer.truncated
    }
  } finally {
    clearTimeout(timeoutTimer)
    if (killTimer) clearTimeout(killTimer)
  }
}

export interface CliStepRun {
  exitCode: number | null
  signal: string | null
  timedOut: boolean
  wallMs: number
  events: Array<Record<string, unknown>>
  invalidJsonLines: number
  stdout: string
  stderr: string
  stdoutTruncated: boolean
  stderrTruncated: boolean
}

export interface CliStepOptions {
  repoRoot: string
  sandbox: SandboxHandle
  manifest: TaskManifest
  step: TaskStep
  stepIndex: number
  prompt: string
  baseUrl: string
  model: string
  contextWindow: number
  reasoningEffort?: string
}

export async function runCliStep(options: CliStepOptions): Promise<CliStepRun> {
  const cliPath = resolve(options.repoRoot, 'packages/cli/src/cli.ts')
  const command = [
    process.execPath,
    '--no-env-file',
    cliPath,
    '--json',
    '--cwd',
    options.sandbox.workspaceDir,
    '--model',
    options.model,
    '--base-url',
    options.baseUrl,
    '--no-api-key',
    '--context-window',
    String(options.contextWindow),
    '--max-turns',
    String(options.manifest.maxTurns ?? 20),
    ...(options.reasoningEffort ? ['--reasoning-effort', options.reasoningEffort] : []),
    ...(options.step.args ?? []),
    '--',
    options.prompt
  ]

  const events: Array<Record<string, unknown>> = []
  let invalidJsonLines = 0
  let lineBuffer = ''

  const consumeLines = (final: boolean): void => {
    let newlineIndex = lineBuffer.indexOf('\n')
    while (newlineIndex !== -1) {
      const line = lineBuffer.slice(0, newlineIndex)
      lineBuffer = lineBuffer.slice(newlineIndex + 1)
      const parsed = parseEventLine(line, options.stepIndex)
      if (parsed.event) events.push(parsed.event)
      if (parsed.invalid) invalidJsonLines += 1
      newlineIndex = lineBuffer.indexOf('\n')
    }
    if (final && lineBuffer.trim() !== '') {
      const parsed = parseEventLine(lineBuffer, options.stepIndex)
      if (parsed.event) events.push(parsed.event)
      if (parsed.invalid) invalidJsonLines += 1
      lineBuffer = ''
    }
  }

  const result = await runProcess({
    command,
    cwd: options.sandbox.workspaceDir,
    env: buildChildEnv(options.sandbox),
    timeoutMs: (options.manifest.timeoutSec ?? 180) * 1000,
    stdoutLimitBytes: 5 * 1024 * 1024,
    stderrLimitBytes: 1024 * 1024,
    onStdoutChunk(chunk) {
      lineBuffer += chunk
      consumeLines(false)
    }
  })
  consumeLines(true)

  return {
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut: result.timedOut,
    wallMs: result.wallMs,
    events,
    invalidJsonLines,
    stdout: result.stdout,
    stderr: result.stderr,
    stdoutTruncated: result.stdoutTruncated,
    stderrTruncated: result.stderrTruncated
  }
}

export interface VerifyRun {
  exitCode: number | null
  signal: string | null
  timedOut: boolean
  wallMs: number
  stdout: string
  stderr: string
  stdoutTruncated: boolean
  stderrTruncated: boolean
}

export interface VerifyRunOptions {
  verifyPath: string
  sandbox: SandboxHandle
  timeoutMs: number
}

export async function runVerifyProcess(options: VerifyRunOptions): Promise<VerifyRun> {
  const result = await runProcess({
    command: [process.execPath, '--no-env-file', options.verifyPath],
    cwd: options.sandbox.workspaceDir,
    env: {
      ...buildChildEnv(options.sandbox),
      EVAL_ARTIFACT_DIR: options.sandbox.artifactsDir,
      EVAL_SANDBOX_DIR: options.sandbox.rootDir,
      EVAL_VERIFY_RESULT: resolve(options.sandbox.rootDir, 'verify-result.json')
    },
    timeoutMs: options.timeoutMs,
    stdoutLimitBytes: 512 * 1024,
    stderrLimitBytes: 512 * 1024
  })
  return {
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut: result.timedOut,
    wallMs: result.wallMs,
    stdout: result.stdout,
    stderr: result.stderr,
    stdoutTruncated: result.stdoutTruncated,
    stderrTruncated: result.stderrTruncated
  }
}

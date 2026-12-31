import { existsSync, statSync } from 'node:fs'
import type { AgentTool } from '@kern/agent'

export interface BashToolParams {
  command: string
  timeout?: number
}

const DEFAULT_TIMEOUT_SECONDS = 120
const MAX_OUTPUT_CHARS = 30_000
const MAX_RAW_OUTPUT_BYTES = 64 * 1024
const KILL_GRACE_MS = 500

function killProcessGroup(pid: number, signal: NodeJS.Signals): void {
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

async function readLimited(
  stream: ReadableStream<Uint8Array>,
  byteLimit: number
): Promise<{ text: string; truncated: boolean }> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  const chunks: string[] = []
  let bytes = 0
  let truncated = false
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (value.byteLength === 0) continue
      if (bytes + value.byteLength > byteLimit) {
        const remaining = byteLimit - bytes
        if (remaining > 0) {
          chunks.push(decoder.decode(value.subarray(0, remaining), { stream: true }))
          bytes = byteLimit
        }
        truncated = true
        continue
      }
      bytes += value.byteLength
      chunks.push(decoder.decode(value, { stream: true }))
    }
    chunks.push(decoder.decode())
  } catch {
    // 进程被终止时流可能中断，保留已读取输出
  } finally {
    reader.releaseLock()
  }
  return { text: chunks.join(''), truncated }
}

function formatOutput(
  stdout: string,
  stderr: string,
  exitCode: number,
  timedOut: boolean,
  aborted: boolean
): { text: string; truncated: boolean } {
  const parts: string[] = []
  if (stdout.trim() !== '') parts.push(stdout.trimEnd())
  if (stderr.trim() !== '') parts.push(`[stderr]\n${stderr.trimEnd()}`)
  if (timedOut) parts.push('[timed out]')
  if (aborted) parts.push('[aborted]')
  if (exitCode !== 0 && !timedOut && !aborted) parts.push(`[exit code: ${exitCode}]`)

  let text = parts.join('\n') || '(no output)'
  let truncated = false
  if (text.length > MAX_OUTPUT_CHARS) {
    const omitted = text.length - MAX_OUTPUT_CHARS
    text = `${text.slice(0, MAX_OUTPUT_CHARS)}\n… (${omitted} characters omitted)`
    truncated = true
  }
  return { text, truncated }
}

export function createBashTool(cwd: string): AgentTool<BashToolParams> {
  return {
    name: 'bash',
    label: 'Bash',
    description:
      'Run a shell command in the working directory. Returns stdout, stderr and exit code. timeout is in seconds (default 120).',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to run with bash -c' },
        timeout: { type: 'number', description: 'Timeout in seconds (default 120)' }
      },
      required: ['command']
    },
    async execute(_toolCallId, params, signal) {
      if (signal?.aborted) throw new Error('Operation aborted')
      if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
        // 提前校验：避免底层 posix_spawn 报误导性的 "ENOENT ... posix_spawn 'bash'" 让模型误以为 bash 不存在
        throw new Error(
          `工作目录不存在或不是目录: ${cwd}（无法启动 bash，请先创建该目录或用正确路径调用）`
        )
      }

      const timeoutSeconds = params.timeout ?? DEFAULT_TIMEOUT_SECONDS
      if (!(timeoutSeconds > 0)) throw new Error(`timeout must be > 0, got ${timeoutSeconds}`)

      const proc = Bun.spawn(['bash', '-c', params.command], {
        cwd,
        stdout: 'pipe',
        stderr: 'pipe',
        env: process.env as Record<string, string>,
        detached: true,
        stdin: 'ignore'
      })

      let timedOut = false
      let terminated = false
      const terminate = (): void => {
        if (terminated) return
        terminated = true
        killProcessGroup(proc.pid, 'SIGTERM')
        // 独立定时器：即使外层 shell 先退出、管道先关闭，宽限期后仍对进程组补发 SIGKILL。
        setTimeout(() => {
          killProcessGroup(proc.pid, 'SIGKILL')
        }, KILL_GRACE_MS)
      }

      const timer = setTimeout(
        () => {
          timedOut = true
          terminate()
        },
        Math.max(1, timeoutSeconds * 1000)
      )
      const onAbort = (): void => {
        terminate()
      }
      if (signal?.aborted) onAbort()
      else signal?.addEventListener('abort', onAbort, { once: true })

      let stdout = ''
      let stderr = ''
      let exitCode = 0
      let rawTruncated = false
      try {
        const [out, err, code] = await Promise.all([
          readLimited(proc.stdout, MAX_RAW_OUTPUT_BYTES),
          readLimited(proc.stderr, MAX_RAW_OUTPUT_BYTES),
          proc.exited
        ])
        stdout = out.text
        stderr = err.text
        exitCode = code
        rawTruncated = out.truncated || err.truncated
      } finally {
        clearTimeout(timer)
        // 若已触发 terminate，宽限期后的 SIGKILL 定时器保持运行（即使外层 shell 已先退出）。
        signal?.removeEventListener('abort', onAbort)
      }

      const aborted = signal?.aborted === true
      const formatted = formatOutput(stdout, stderr, exitCode, timedOut, aborted)
      const truncated = formatted.truncated || rawTruncated
      return {
        content: [{ type: 'text', text: formatted.text }],
        details: { exitCode, timedOut, aborted, truncated },
        isError: aborted || timedOut || exitCode !== 0
      }
    }
  }
}

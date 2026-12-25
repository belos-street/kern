import { existsSync, statSync } from 'node:fs'
import type { AgentTool } from '@kern/agent'

export interface BashToolParams {
  command: string
  timeout?: number
}

const DEFAULT_TIMEOUT_SECONDS = 120
const MAX_OUTPUT_CHARS = 30_000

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
        env: process.env as Record<string, string>
      })

      let timedOut = false
      const timer = setTimeout(
        () => {
          timedOut = true
          proc.kill()
        },
        Math.max(1, timeoutSeconds * 1000)
      )
      const onAbort = (): void => {
        proc.kill()
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      let stdout = ''
      let stderr = ''
      let exitCode = 0
      try {
        const [out, err, code] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited
        ])
        stdout = out
        stderr = err
        exitCode = code
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }

      const aborted = signal?.aborted === true
      const { text, truncated } = formatOutput(stdout, stderr, exitCode, timedOut, aborted)
      return {
        content: [{ type: 'text', text }],
        details: { exitCode, timedOut, aborted, truncated },
        isError: aborted || timedOut || exitCode !== 0
      }
    }
  }
}

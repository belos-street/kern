/**
 * Dogfooding 派活执行脚本：用 Kern 驱动本地模型执行一个切片任务，隔离会话目录并汇总 token / 耗时。
 *
 * 用法：
 *   bun .agents/skills/dogfood-self-evolution/scripts/run-dogfood.ts \
 *     --prompt-file /tmp/slice-prompt.txt --max-turns 10 --timeout-sec 240
 */

import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

interface Options {
  promptFile?: string
  prompt?: string
  cwd: string
  baseUrl: string
  model: string
  maxTurns: number
  timeoutSec: number
  noApiKey: boolean
  outDir?: string
}

const REPO_ROOT = resolve(import.meta.dir, '../../../..')

const HELP = `Usage: bun run-dogfood.ts (--prompt-file <file> | --prompt <text>) [options]
Options:
  --cwd <dir>          Working directory for the slice (default: kern repo root)
  --base-url <url>     OpenAI-compatible base URL (default: $KERN_BASE_URL or $LOCAL_BASE_URL or http://127.0.0.1:1234/v1)
  --model <id>         Model id (default: $KERN_MODEL or $LOCAL_MODEL or qwen/qwen4-35b-a3b)
  --max-turns <n>      Max tool-execution rounds before Kern brakes (default: 12)
  --timeout-sec <sec>  Wall timeout; sends SIGINT then SIGKILL after 5s (default: 300)
  --no-api-key         Force no Authorization header (auto-enabled for localhost / 127.0.0.1)
  --out-dir <dir>      Directory to keep isolated session logs (default: fresh mkdtemp under tmpdir)
`

function parseArgs(argv: string[]): Options | null {
  if (argv.includes('--help') || argv.includes('-h')) return null
  const opts: Partial<Options> & { noApiKey: boolean } = {
    cwd: REPO_ROOT,
    baseUrl:
      process.env.KERN_BASE_URL || process.env.LOCAL_BASE_URL || 'http://127.0.0.1:1234/v1',
    model: process.env.KERN_MODEL || process.env.LOCAL_MODEL || 'qwen/qwen4-35b-a3b',
    maxTurns: 12,
    timeoutSec: 300,
    noApiKey: false
  }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!
    const next = (): string => {
      const value = argv[++i]
      if (value === undefined) throw new Error(`Missing value for ${flag}`)
      return value
    }
    switch (flag) {
      case '--prompt-file':
        opts.promptFile = next()
        break
      case '--prompt':
        opts.prompt = next()
        break
      case '--cwd':
        opts.cwd = next()
        break
      case '--base-url':
        opts.baseUrl = next()
        break
      case '--model':
        opts.model = next()
        break
      case '--max-turns':
        opts.maxTurns = Number(next())
        break
      case '--timeout-sec':
        opts.timeoutSec = Number(next())
        break
      case '--out-dir':
        opts.outDir = next()
        break
      case '--no-api-key':
        opts.noApiKey = true
        break
      default:
        throw new Error(`Unknown flag: ${flag}`)
    }
  }
  if (!opts.promptFile && !opts.prompt) throw new Error('Either --prompt-file or --prompt is required')
  if (!Number.isInteger(opts.maxTurns) || opts.maxTurns! < 1) throw new Error('--max-turns must be >= 1')
  if (!Number.isFinite(opts.timeoutSec) || opts.timeoutSec! < 1) throw new Error('--timeout-sec must be >= 1')
  return opts as Options
}

async function main(): Promise<number> {
  let opts: Options | null
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    return 1
  }
  if (!opts) {
    process.stdout.write(HELP)
    return 0
  }

  const prompt = opts.promptFile ? readFileSync(opts.promptFile, 'utf8').trim() : opts.prompt!.trim()
  if (!existsSync(opts.cwd) || !statSync(opts.cwd).isDirectory()) {
    process.stderr.write(`--cwd 不是已存在的目录: ${opts.cwd}\n`)
    return 1
  }

  const sessionDir = opts.outDir ?? mkdtempSync(join(tmpdir(), 'kern-dogfood-'))
  const isLocalHost = opts.baseUrl.includes('127.0.0.1') || opts.baseUrl.includes('localhost')
  const noApiKey = opts.noApiKey || isLocalHost

  const cliPath = join(REPO_ROOT, 'packages', 'cli', 'src', 'cli.ts')
  const args = [
    cliPath,
    '--base-url',
    opts.baseUrl,
    '--model',
    opts.model,
    '--max-turns',
    String(opts.maxTurns),
    '--thinking',
    '--show-tools',
    '--cwd',
    opts.cwd,
    ...(noApiKey ? ['--no-api-key'] : []),
    '-p',
    prompt
  ]

  const startedAt = Date.now()
  const proc = Bun.spawn(['bun', ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, KERN_SESSION_DIR: sessionDir }
  })

  let timedOut = false
  const killTimer = setTimeout(() => {
    timedOut = true
    proc.kill('SIGINT')
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill('SIGKILL')
    }, 5000)
  }, opts.timeoutSec * 1000)

  const [exitCode, stdoutText, stderrText] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text()
  ])
  clearTimeout(killTimer)

  writeFileSync(join(sessionDir, 'stdout.log'), stdoutText)
  writeFileSync(join(sessionDir, 'stderr.log'), stderrText)

  let llmCalls = 0
  let inputTokens = 0
  let outputTokens = 0
  let toolCalls = 0

  for (const file of new Bun.Glob('**/*.jsonl').scanSync({ cwd: sessionDir, absolute: true })) {
    const lines = readFileSync(file, 'utf8').split('\n')
    for (const line of lines) {
      if (!line.trim()) continue
      try {
        const entry = JSON.parse(line) as { type?: string; message?: Record<string, unknown> }
        if (entry.type !== 'message' || !entry.message) continue
        const m = entry.message as {
          role?: string
          usage?: { input?: number; output?: number }
          content?: Array<{ type?: string }>
        }
        if (m.role === 'assistant') {
          llmCalls += 1
          inputTokens += m.usage?.input ?? 0
          outputTokens += m.usage?.output ?? 0
          for (const block of m.content ?? []) {
            if (block.type === 'toolCall') toolCalls += 1
          }
        }
      } catch {
        // 忽略非完整 JSON 行
      }
    }
  }

  const report = {
    exitCode,
    timedOut,
    durationSec: Math.round((Date.now() - startedAt) / 100) / 10,
    llmCalls,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    toolCalls,
    sessionDir,
    stdoutTail: stdoutText.slice(-600),
    stderrTail: stderrText.slice(-600)
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  return 0
}

process.exitCode = await main()

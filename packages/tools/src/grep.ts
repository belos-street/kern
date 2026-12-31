import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join, relative } from 'node:path'
import type { AgentTool } from '@kern/agent'
import { resolveToolPath } from './paths.ts'

export interface GrepToolParams {
  pattern: string
  path?: string
  glob?: string
}

const MAX_MATCHES = 200
const MAX_OUTPUT_CHARS = 20_000
const MAX_FALLBACK_FILE_BYTES = 2_000_000
const RG_TIMEOUT_MS = 10_000

function capMatches(
  lines: string[],
  total: number,
  truncatedInput: boolean
): { lines: string[]; truncated: boolean } {
  const limited = lines.slice(0, MAX_MATCHES)
  let text = ''
  const kept: string[] = []
  for (const line of limited) {
    if (text.length + line.length + 1 > MAX_OUTPUT_CHARS) break
    kept.push(line)
    text += `${line}\n`
  }
  return {
    lines: kept,
    truncated: truncatedInput || kept.length < total || lines.length > MAX_MATCHES
  }
}

function matchesGlob(
  globPattern: string | undefined,
  relBase: string,
  relCwd: string,
  filePath: string
): boolean {
  if (!globPattern) return true
  const glob = new Bun.Glob(globPattern)
  return glob.match(relBase) || glob.match(relCwd) || glob.match(basename(filePath))
}

async function runRg(
  cwd: string,
  base: string,
  params: GrepToolParams,
  signal: AbortSignal | undefined
): Promise<{ lines: string[]; total: number; truncated: boolean } | undefined> {
  const rg = Bun.which('rg')
  if (!rg) return undefined
  if (signal?.aborted) throw new Error('Operation aborted')
  const pathArg = relative(cwd, base) || '.'
  const args = ['--line-number', '--with-filename', '--no-heading', '--color=never']
  if (params.glob) {
    if (statSync(base).isFile()) {
      const relBase = relative(base, base)
      if (!matchesGlob(params.glob, relBase || basename(base), pathArg, base)) {
        return { lines: [], total: 0, truncated: false }
      }
    } else {
      args.push('--glob', params.glob)
    }
  }
  args.push('--', params.pattern, pathArg)
  const proc = Bun.spawn([rg, ...args], {
    cwd,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe'
  })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    proc.kill('SIGKILL')
  }, RG_TIMEOUT_MS)
  const onAbort = (): void => {
    proc.kill('SIGKILL')
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited
    ])
    if (timedOut) throw new Error(`grep timed out after ${RG_TIMEOUT_MS}ms`)
    if (signal?.aborted) throw new Error('Operation aborted')
    if (exitCode === 1) return { lines: [], total: 0, truncated: false }
    if (exitCode !== 0) {
      throw new Error(
        `Invalid regular expression or rg error (exit ${exitCode}): ${stderr.trim().slice(0, 500)}`
      )
    }
    const lines = stdout
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => (line.startsWith('./') ? line.slice(2) : line))
    return { lines, total: lines.length, truncated: lines.length > MAX_MATCHES }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

function fallbackSearch(
  cwd: string,
  base: string,
  params: GrepToolParams,
  signal: AbortSignal | undefined
): { lines: string[]; total: number; truncated: boolean } {
  if (signal?.aborted) throw new Error('Operation aborted')
  let regex: RegExp
  try {
    regex = new RegExp(params.pattern)
  } catch (error) {
    throw new Error(
      `Invalid regular expression: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    )
  }

  const matches: string[] = []
  let total = 0
  let truncated = false

  const scanFile = (file: string): void => {
    if (signal?.aborted) throw new Error('Operation aborted')
    if (total >= MAX_MATCHES) {
      truncated = true
      return
    }
    try {
      const stats = lstatSync(file)
      if (!stats.isFile() || stats.size > MAX_FALLBACK_FILE_BYTES) return
      const buffer = readFileSync(file)
      const sample = buffer.subarray(0, Math.min(buffer.length, 8000))
      if (sample.includes(0)) return
      const lines = buffer.toString('utf8').split('\n')
      const relCwd = relative(cwd, file) || basename(file)
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index] ?? ''
        if (!regex.test(line)) continue
        total += 1
        if (matches.length < MAX_MATCHES) {
          matches.push(`${relCwd}:${index + 1}:${line.trimEnd()}`)
        } else {
          truncated = true
        }
        if (total >= MAX_MATCHES * 10) {
          truncated = true
          return
        }
      }
    } catch (error) {
      if (signal?.aborted) throw new Error('Operation aborted', { cause: error })
    }
  }

  const visitDir = (dir: string): void => {
    if (signal?.aborted) throw new Error('Operation aborted')
    let entries: Array<{
      name: string
      isDirectory(): boolean
      isFile(): boolean
      isSymbolicLink(): boolean
    }>
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      if (signal?.aborted) throw new Error('Operation aborted')
      return
    }
    for (const entry of entries) {
      if (signal?.aborted) throw new Error('Operation aborted')
      if (entry.name === '.git' || entry.name === 'node_modules') continue
      const fullPath = join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      const relBase = relative(base, fullPath)
      if (entry.isDirectory()) {
        visitDir(fullPath)
        continue
      }
      if (!entry.isFile()) continue
      if (!matchesGlob(params.glob, relBase, relative(cwd, fullPath), fullPath)) continue
      scanFile(fullPath)
    }
  }

  if (statSync(base).isFile()) {
    if (matchesGlob(params.glob, basename(base), relative(cwd, base), base)) scanFile(base)
  } else {
    visitDir(base)
  }
  return { lines: matches, total, truncated }
}

export function createGrepTool(cwd: string): AgentTool<GrepToolParams> {
  return {
    name: 'grep',
    label: 'Grep',
    description:
      'Search files with a regular expression. Uses ripgrep when available, otherwise a simple built-in fallback.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regular expression pattern' },
        path: {
          type: 'string',
          description: 'File or directory path (default: working directory)'
        },
        glob: {
          type: 'string',
          description: 'Optional glob filter matched against path or basename'
        }
      },
      required: ['pattern']
    },
    async execute(_toolCallId, params, signal) {
      if (params.pattern === '') throw new Error('pattern must not be empty')
      if (signal?.aborted) throw new Error('Operation aborted')
      const base = resolveToolPath(cwd, params.path ?? '.')
      if (!existsSync(base)) throw new Error(`Path not found: ${params.path ?? '.'}`)

      const result =
        (await runRg(cwd, base, params, signal)) ?? fallbackSearch(cwd, base, params, signal)
      const capped = capMatches(result.lines, result.total, result.truncated)
      const text = capped.lines.join('\n')
      const omitted = Math.max(0, result.total - capped.lines.length)
      const suffix = capped.truncated
        ? `${text === '' ? '' : `${text}\n`}… (${omitted > 0 ? `${omitted} more matches` : 'more matches truncated'})`
        : text
      return {
        content: [{ type: 'text', text: result.total === 0 ? '(no matches)' : suffix }],
        details: {
          base,
          matches: capped.lines.length,
          total: result.total,
          truncated: capped.truncated
        }
      }
    }
  }
}

import { afterEach, describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBashTool } from './bash.ts'
import { createEditTool } from './edit.ts'
import { createReadTool } from './read.ts'
import { createTools } from './index.ts'
import { createWriteTool } from './write.ts'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kern-tools-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('read tool', () => {
  test('reads a file with line numbers and supports offset / limit', async () => {
    const cwd = makeTempDir()
    writeFileSync(join(cwd, 'a.txt'), 'line1\nline2\nline3\n', 'utf8')
    const tool = createReadTool(cwd)

    const whole = await tool.execute('call_1', { path: 'a.txt' })
    expect(whole.content[0]?.text).toBe('1\tline1\n2\tline2\n3\tline3')
    expect(whole.details).toMatchObject({ lines: 3, totalLines: 3 })

    const sliced = await tool.execute('call_2', { path: 'a.txt', offset: 2, limit: 1 })
    expect(sliced.content[0]?.text).toBe('2\tline2\n… (1 more lines)')
    expect(sliced.details).toMatchObject({ lines: 1, totalLines: 3 })
  })

  test('handles empty files, out-of-range offsets and missing files', async () => {
    const cwd = makeTempDir()
    writeFileSync(join(cwd, 'empty.txt'), '', 'utf8')
    const tool = createReadTool(cwd)

    const empty = await tool.execute('call_1', { path: 'empty.txt' })
    expect(empty.content[0]?.text).toBe('(empty file)')

    writeFileSync(join(cwd, 'a.txt'), 'only\n', 'utf8')
    const beyond = await tool.execute('call_2', { path: 'a.txt', offset: 10 })
    expect(beyond.content[0]?.text).toBe('(no lines at offset 10; file has 1 lines)')

    await expect(tool.execute('call_3', { path: 'missing.txt' })).rejects.toThrow()
    await expect(tool.execute('call_4', { path: 'a.txt', offset: 0 })).rejects.toThrow(
      'offset must be >= 1'
    )
  })
})

describe('write tool', () => {
  test('writes files and creates missing parent directories', async () => {
    const cwd = makeTempDir()
    const tool = createWriteTool(cwd)

    const result = await tool.execute('call_1', {
      path: 'nested/dir/b.txt',
      content: 'hello world'
    })

    expect(existsSync(join(cwd, 'nested/dir/b.txt'))).toBe(true)
    expect(readFileSync(join(cwd, 'nested/dir/b.txt'), 'utf8')).toBe('hello world')
    expect(result.content[0]?.text).toBe('Wrote 11 bytes to nested/dir/b.txt')
    expect(result.details).toMatchObject({ bytes: 11 })
  })
})

describe('edit tool', () => {
  test('replaces a unique occurrence', async () => {
    const cwd = makeTempDir()
    writeFileSync(join(cwd, 'a.txt'), 'alpha beta gamma', 'utf8')
    const tool = createEditTool(cwd)

    const result = await tool.execute('call_1', {
      path: 'a.txt',
      oldText: 'beta',
      newText: 'BETA'
    })

    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('alpha BETA gamma')
    expect(result.content[0]?.text).toBe('Edited a.txt (1 replacement)')
  })

  test('rejects missing or ambiguous matches and supports replaceAll', async () => {
    const cwd = makeTempDir()
    writeFileSync(join(cwd, 'a.txt'), 'foo foo bar', 'utf8')
    const tool = createEditTool(cwd)

    await expect(
      tool.execute('call_1', { path: 'a.txt', oldText: 'missing', newText: 'x' })
    ).rejects.toThrow('oldText not found in a.txt')
    await expect(
      tool.execute('call_2', { path: 'a.txt', oldText: 'foo', newText: 'x' })
    ).rejects.toThrow('oldText appears 2 times in a.txt')
    await expect(
      tool.execute('call_3', { path: 'a.txt', oldText: '', newText: 'x' })
    ).rejects.toThrow('oldText must not be empty')

    const result = await tool.execute('call_4', {
      path: 'a.txt',
      oldText: 'foo',
      newText: '$1',
      replaceAll: true
    })
    expect(readFileSync(join(cwd, 'a.txt'), 'utf8')).toBe('$1 $1 bar')
    expect(result.content[0]?.text).toBe('Edited a.txt (2 replacements)')
  })
})

describe('bash tool', () => {
  test('runs commands in the working directory and captures output', async () => {
    const cwd = makeTempDir()
    const tool = createBashTool(cwd)

    const result = await tool.execute('call_1', { command: 'echo hello && pwd' })
    expect(result.isError).toBe(false)
    expect(result.content[0]?.text).toBe(`hello\n${realpathSync(cwd)}`)
    expect(result.details).toMatchObject({
      exitCode: 0,
      timedOut: false,
      aborted: false,
      truncated: false
    })
  })

  test('reports a clear working-directory error instead of posix_spawn ENOENT', async () => {
    const missingCwd = '/tmp/kern-definitely-missing-cwd-dir-123456'
    rmSync(missingCwd, { recursive: true, force: true })
    const tool = createBashTool(missingCwd)

    await expect(tool.execute('call_x', { command: 'echo hi' })).rejects.toThrow('工作目录不存在')
  })

  test('reports stderr and non-zero exit codes', async () => {
    const cwd = makeTempDir()
    const tool = createBashTool(cwd)

    const result = await tool.execute('call_1', { command: 'echo oops >&2; exit 3' })
    expect(result.isError).toBe(true)
    expect(result.content[0]?.text).toBe('[stderr]\noops\n[exit code: 3]')
    expect(result.details).toMatchObject({ exitCode: 3 })
  })

  test('enforces timeouts and abort signals', async () => {
    const cwd = makeTempDir()
    const tool = createBashTool(cwd)

    const timedOut = await tool.execute('call_1', { command: 'sleep 5', timeout: 0.05 })
    expect(timedOut.isError).toBe(true)
    expect(timedOut.content[0]?.text).toContain('[timed out]')
    expect(timedOut.details).toMatchObject({ timedOut: true })

    const controller = new AbortController()
    const pending = tool.execute('call_2', { command: 'sleep 5' }, controller.signal)
    setTimeout(() => controller.abort(), 20)
    const aborted = await pending
    expect(aborted.isError).toBe(true)
    expect(aborted.content[0]?.text).toContain('[aborted]')
    expect(aborted.details).toMatchObject({ aborted: true })
  })

  test('kills background grandchildren on timeout and returns promptly', async () => {
    const cwd = makeTempDir()
    const tool = createBashTool(cwd)
    const started = Date.now()
    const result = await tool.execute('call_bg', {
      command: 'sleep 30 & echo $! > child.pid; wait',
      timeout: 0.2
    })
    expect(Date.now() - started).toBeLessThan(2000)
    expect(result.isError).toBe(true)
    expect(result.details).toMatchObject({ timedOut: true })
    const pid = Number(readFileSync(join(cwd, 'child.pid'), 'utf8').trim())
    expect(Number.isInteger(pid) && pid > 0).toBe(true)
    let alive = true
    const deadline = Date.now() + 1000
    while (Date.now() < deadline) {
      try {
        process.kill(pid, 0)
        await new Promise((resolve) => setTimeout(resolve, 20))
      } catch {
        alive = false
        break
      }
    }
    expect(alive).toBe(false)
  })

  test('truncates very large output', async () => {
    const cwd = makeTempDir()
    const tool = createBashTool(cwd)

    const result = await tool.execute('call_1', { command: "printf 'a%.0s' {1..35000}" })
    const text = result.content[0]?.text ?? ''
    expect(text).toContain('characters omitted')
    expect(text.length).toBeLessThan(31_000)
    expect(result.details).toMatchObject({ truncated: true })
  })
})

describe('createTools', () => {
  test('returns the four built-in tools bound to the working directory', () => {
    const cwd = makeTempDir()
    mkdirSync(join(cwd, 'sub'), { recursive: true })
    const tools = createTools(cwd)
    expect(tools.map((tool) => tool.name)).toEqual(['read', 'write', 'edit', 'bash'])
  })
})

describe('bash stubborn grandchild cleanup', () => {
  test('SIGKILL fallback still runs after shell exits early', async () => {
    const cwd = makeTempDir()
    const tool = createBashTool(cwd)
    const result = await tool.execute('call_stubborn', {
      command: "(trap '' TERM; exec sleep 30) >/dev/null 2>&1 & echo $! > stubborn.pid; wait",
      timeout: 0.2
    })
    expect(result.isError).toBe(true)
    expect(result.details).toMatchObject({ timedOut: true })
    const pid = Number(readFileSync(join(cwd, 'stubborn.pid'), 'utf8').trim())
    expect(pid).toBeGreaterThan(0)
    await Bun.sleep(900)
    let alive = true
    try {
      process.kill(pid, 0)
    } catch {
      alive = false
    }
    expect(alive).toBe(false)
  })
})

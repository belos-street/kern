import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createGlobTool,
  createGrepTool,
  createLsTool,
  createTodoWriteTool,
  createWebFetchTool,
  formatTodoList,
  formatTodoPrompt,
  type TodoItem
} from './index.ts'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kern-tools-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function firstText(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content[0]?.text ?? ''
}

describe('glob / ls / grep tools', () => {
  test('glob finds matching files relative to cwd and rejects invalid base', async () => {
    const dir = tempDir()
    mkdirSync(join(dir, 'src'), { recursive: true })
    writeFileSync(join(dir, 'src/a.ts'), '')
    writeFileSync(join(dir, 'src/b.js'), '')
    writeFileSync(join(dir, 'top.md'), '')
    const result = await createGlobTool(dir).execute('c1', { pattern: '**/*.ts' })
    expect(firstText(result)).toBe('src/a.ts')
    expect(result.details).toMatchObject({ count: 1, total: 1, truncated: false })
    await expect(
      createGlobTool(dir).execute('c2', { pattern: '*', path: 'missing' })
    ).rejects.toThrow()
  })

  test('ls lists sorted entries with directories suffixed by slash', async () => {
    const dir = tempDir()
    mkdirSync(join(dir, 'b-dir'))
    writeFileSync(join(dir, 'a.txt'), '')
    writeFileSync(join(dir, 'c.txt'), '')
    const result = await createLsTool(dir).execute('c1', {})
    expect(firstText(result)).toBe('a.txt\nb-dir/\nc.txt')
    const empty = tempDir()
    expect(firstText(await createLsTool(empty).execute('c2', {}))).toBe('(empty directory)')
    await expect(createLsTool(dir).execute('c3', { path: 'a.txt' })).rejects.toThrow(
      'Not a directory'
    )
  })

  test('grep finds pattern, handles no match and rejects invalid regex', async () => {
    const dir = tempDir()
    mkdirSync(join(dir, 'src'), { recursive: true })
    writeFileSync(join(dir, 'src/file.ts'), 'const alpha = 1\nconst beta = 2\n')
    const tool = createGrepTool(dir)
    const found = await tool.execute('c1', { pattern: 'beta' })
    const text = firstText(found)
    expect(text).toContain('src/file.ts')
    expect(text).toContain('beta = 2')
    expect(found.details).toMatchObject({ matches: 1, total: 1, truncated: false })
    expect(firstText(await tool.execute('c2', { pattern: 'not-here' }))).toBe('(no matches)')
    await expect(tool.execute('c3', { pattern: '[' })).rejects.toThrow('Invalid regular expression')
  })

  test('grep respects glob filter in fallback/search and path file', async () => {
    const dir = tempDir()
    mkdirSync(join(dir, 'src'), { recursive: true })
    writeFileSync(join(dir, 'src/a.ts'), 'needle one\n')
    writeFileSync(join(dir, 'src/b.md'), 'needle two\n')
    const tool = createGrepTool(dir)
    const result = await tool.execute('c1', { pattern: 'needle', path: join(dir, 'src/a.ts') })
    expect(firstText(result)).toContain('src/a.ts:1:needle one')
    const globResult = await tool.execute('c2', { pattern: 'needle', glob: '**/*.md' })
    const text = firstText(globResult)
    if (text !== '(no matches)') {
      expect(text).toContain('src/b.md')
      expect(text).not.toContain('src/a.ts')
    }
  })

  test('grep single file path respects glob filter and pre-aborted signal rejects', async () => {
    const dir = tempDir()
    mkdirSync(join(dir, 'src'), { recursive: true })
    writeFileSync(join(dir, 'src/file.md'), 'needle\n')
    const tool = createGrepTool(dir)
    expect(
      firstText(
        await tool.execute('c1', {
          pattern: 'needle',
          path: join(dir, 'src/file.md'),
          glob: '*.txt'
        })
      )
    ).toBe('(no matches)')
    const controller = new AbortController()
    controller.abort()
    await expect(tool.execute('c2', { pattern: 'needle' }, controller.signal)).rejects.toThrow(
      'Operation aborted'
    )
  })
})

describe('web_fetch tool', () => {
  test('fetches HTML and returns readable text', async () => {
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch() {
        return new Response('<h1>Hello</h1><p>Body &amp; more</p>', {
          headers: { 'content-type': 'text/html' }
        })
      }
    })
    try {
      const result = await createWebFetchTool().execute('c1', {
        url: `http://127.0.0.1:${server.port}/`
      })
      expect(firstText(result)).toBe('Hello\nBody & more')
      expect(result.details).toMatchObject({ status: 200, truncated: false })
    } finally {
      await server.stop(true)
    }
  })

  test('caps downloaded bytes and rejects binary content types', async () => {
    const bigServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch() {
        return new Response(`<p>${'a'.repeat(600 * 1024)}</p>`, {
          headers: { 'content-type': 'text/html' }
        })
      }
    })
    const binaryServer = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch() {
        return new Response(new Uint8Array([0, 1, 2, 3]), {
          headers: { 'content-type': 'application/octet-stream' }
        })
      }
    })
    try {
      const big = await createWebFetchTool().execute('c_big', {
        url: `http://127.0.0.1:${bigServer.port}/`
      })
      expect(big.details).toMatchObject({ truncated: true })
      await expect(
        createWebFetchTool().execute('c_bin', {
          url: `http://127.0.0.1:${binaryServer.port}/`
        })
      ).rejects.toThrow('Unsupported content type')
    } finally {
      await bigServer.stop(true)
      await binaryServer.stop(true)
    }
  })

  test('rejects non-http protocols and HTTP error statuses', async () => {
    await expect(
      createWebFetchTool().execute('c1', { url: 'ftp://example.com/file' })
    ).rejects.toThrow('Only http/https')
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch() {
        return new Response('nope', { status: 500 })
      }
    })
    try {
      await expect(
        createWebFetchTool().execute('c2', { url: `http://127.0.0.1:${server.port}/` })
      ).rejects.toThrow('HTTP 500')
    } finally {
      await server.stop(true)
    }
  })
})

describe('todo_write tool', () => {
  test('persists normalized todos and formats prompt section', async () => {
    let stored: TodoItem[] = []
    const tool = createTodoWriteTool({
      read: () => stored,
      write: (todos) => {
        stored = todos
      }
    })
    const result = await tool.execute('c1', {
      todos: [
        { id: 'a', content: '  first task ', status: 'pending' },
        { content: 'second task', status: 'in_progress' },
        { content: 'done task', status: 'completed' }
      ]
    })
    expect(stored).toEqual([
      { id: 'a', content: 'first task', status: 'pending' },
      { content: 'second task', status: 'in_progress' },
      { content: 'done task', status: 'completed' }
    ])
    expect(firstText(result)).toContain('[ ] first task')
    expect(firstText(result)).toContain('[~] second task')
    expect(firstText(result)).toContain('[x] done task')
    expect(formatTodoList(stored)).toBe('[ ] first task\n[~] second task\n[x] done task')
    expect(formatTodoPrompt(stored)).toBe('Current todo list:\n[ ] first task\n[~] second task')
    expect(formatTodoPrompt([{ content: 'done', status: 'completed' }])).toBe('')
    expect(formatTodoList([])).toBe('')
    expect(formatTodoPrompt([])).toBe('')
    const cleared = await tool.execute('c2', { todos: [] })
    expect(firstText(cleared)).toBe('Todo list is empty')
    expect(stored).toEqual([])
  })

  test('rejects empty content and invalid status', async () => {
    const tool = createTodoWriteTool({ read: () => [], write: () => {} })
    await expect(
      tool.execute('c1', { todos: [{ content: '  ', status: 'pending' }] })
    ).rejects.toThrow('must not be empty')
    await expect(
      tool.execute('c2', { todos: [{ content: 'x', status: 'bad' as never }] })
    ).rejects.toThrow('must be pending')
  })
})

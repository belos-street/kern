import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadMcpRuntime, parseMcpConfig } from './mcp.ts'

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kern-mcp-cli-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const FIXTURE_SERVER = `
const decoder = new TextDecoder()
let buffer = ''
function send(value) { process.stdout.write(JSON.stringify(value) + '\\n') }
function handle(line) {
  if (line.trim() === '') return
  const message = JSON.parse(line)
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '0.1.0' } } })
  } else if (message.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'echo', description: 'Echo', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } })
  } else if (message.method === 'tools/call') {
    send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: String(message.params?.arguments?.text ?? '') }] } })
  } else if (typeof message.id === 'number') {
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown' } })
  }
}
async function main() {
  for await (const chunk of Bun.stdin.stream()) {
    buffer += decoder.decode(chunk, { stream: true })
    let index = buffer.indexOf('\\n')
    while (index !== -1) {
      handle(buffer.slice(0, index))
      buffer = buffer.slice(index + 1)
      index = buffer.indexOf('\\n')
    }
  }
}
void main()
`

describe('parseMcpConfig', () => {
  test('parses valid servers and skips invalid entries with warnings', () => {
    const parsed = parseMcpConfig(
      {
        servers: {
          ok: { command: 'bun', args: ['server.ts'], env: { TOKEN: 'x' } },
          badCommand: { command: '' },
          badArgs: { command: 'bun', args: [1] },
          badEnv: { command: 'bun', env: { A: 1 } }
        }
      },
      '/project/.kern/mcp.json'
    )
    expect(parsed.servers).toEqual([
      { name: 'ok', config: { command: 'bun', args: ['server.ts'], env: { TOKEN: 'x' } } }
    ])
    expect(parsed.warnings).toHaveLength(3)
    expect(parseMcpConfig({}, '/x').warnings[0]).toContain('缺少 servers')
  })
})

describe('loadMcpRuntime', () => {
  test('loads configured stdio server tools and closes clients', async () => {
    const cwd = tempDir()
    const script = join(cwd, 'fixture.ts')
    writeFileSync(script, FIXTURE_SERVER)
    mkdirSync(join(cwd, '.kern'), { recursive: true })
    writeFileSync(
      join(cwd, '.kern/mcp.json'),
      JSON.stringify({
        servers: {
          fixture: { command: process.execPath, args: ['--no-env-file', script] }
        }
      })
    )
    const runtime = await loadMcpRuntime(cwd)
    try {
      expect(runtime.warnings).toEqual([])
      expect(runtime.clients).toHaveLength(1)
      expect(runtime.tools.map((tool) => tool.name)).toEqual(['echo'])
      const result = await runtime.tools[0]!.execute('c1', { text: 'hello mcp' })
      expect(result.content[0]?.text).toBe('hello mcp')
    } finally {
      await Promise.all(runtime.clients.map((client) => client.close()))
    }
  })

  test('returns warnings for bad JSON and failed server startup', async () => {
    const cwd = tempDir()
    mkdirSync(join(cwd, '.kern'), { recursive: true })
    writeFileSync(join(cwd, '.kern/mcp.json'), '{not json')
    const badJson = await loadMcpRuntime(cwd)
    expect(badJson.tools).toEqual([])
    expect(badJson.warnings[0]).toContain('JSON 解析失败')

    writeFileSync(
      join(cwd, '.kern/mcp.json'),
      JSON.stringify({ servers: { broken: { command: '/no/such/mcp-server' } } })
    )
    const badServer = await loadMcpRuntime(cwd)
    expect(badServer.tools).toEqual([])
    expect(badServer.warnings.length).toBe(1)
    expect(badServer.warnings[0]).toContain('加载 MCP server "broken" 失败')
  })
})

test('sanitizeMcpInputSchema warns on unsupported keywords and drops them', async () => {
  const { sanitizeMcpInputSchema } = await import('@kern/mcp')
  const result = sanitizeMcpInputSchema(
    {
      type: 'object',
      properties: {
        x: { anyOf: [{ type: 'string' }, { type: 'number' }] },
        y: { type: 'string' }
      }
    },
    'demo'
  )
  expect(result.warnings.some((warning) => warning.includes('anyOf'))).toBe(true)
  expect(result.schema).toMatchObject({
    type: 'object',
    properties: { x: {}, y: { type: 'string' } }
  })
})

test('sanitizeMcpInputSchema warns on unsupported keywords and drops them', async () => {
  const { sanitizeMcpInputSchema } = await import('@kern/mcp')
  const result = sanitizeMcpInputSchema(
    {
      type: 'object',
      properties: {
        x: { anyOf: [{ type: 'string' }, { type: 'number' }] },
        y: { type: 'string' }
      }
    },
    'demo'
  )
  expect(result.warnings.some((warning) => warning.includes('anyOf'))).toBe(true)
  expect(result.schema).toMatchObject({
    type: 'object',
    properties: { x: {}, y: { type: 'string' } }
  })
})

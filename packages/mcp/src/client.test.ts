import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { McpStdioClient, mcpToolToAgentTool } from './index.ts'

const FIXTURE_SERVER = `
const decoder = new TextDecoder()
let buffer = ''
function send(value) {
  process.stdout.write(JSON.stringify(value) + '\\n')
}
function handle(line) {
  if (line.trim() === '') return
  const message = JSON.parse(line)
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '0.1.0' } } })
    return
  }
  if (message.method === 'notifications/initialized') return
  if (message.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: message.id, result: { tools: [
      { name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
      { name: 'fail', description: 'Always fails', inputSchema: { type: 'object', properties: {} } }
    ] } })
    return
  }
  if (message.method === 'tools/call') {
    const name = message.params?.name
    const args = message.params?.arguments ?? {}
    if (name === 'echo') {
      send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: String(args.text ?? '') }] } })
    } else if (name === 'fail') {
      send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'boom' }], isError: true } })
    } else {
      send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown tool' } })
    }
    return
  }
  if (typeof message.id === 'number') {
    send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown method' } })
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

const tempDirs: string[] = []

function makeFixture(): { dir: string; script: string } {
  const dir = mkdtempSync(join(tmpdir(), 'kern-mcp-test-'))
  tempDirs.push(dir)
  const script = join(dir, 'fixture-server.ts')
  writeFileSync(script, FIXTURE_SERVER)
  return { dir, script }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('McpStdioClient', () => {
  test('connects, lists tools, calls tools and closes cleanly', async () => {
    const { dir, script } = makeFixture()
    const client = new McpStdioClient(
      { command: process.execPath, args: ['--no-env-file', script] },
      { name: 'fixture', cwd: dir }
    )
    try {
      await client.connect()
      expect(client.connected).toBe(true)
      expect(client.getTools().map((tool) => tool.name)).toEqual(['echo', 'fail'])
      const echo = await client.callTool('echo', { text: 'hello' })
      expect(echo.isError).not.toBe(true)
      expect(echo.content?.[0]?.text).toBe('hello')
      const failed = await client.callTool('fail', {})
      expect(failed.isError).toBe(true)
      expect(failed.content?.[0]?.text).toBe('boom')
      await expect(client.callTool('missing', {})).rejects.toThrow('MCP error')
    } finally {
      await client.close()
    }
    expect(client.connected).toBe(false)
    await client.close()
  })

  test('adapter maps MCP tool to AgentTool and preserves result shape', async () => {
    const { dir, script } = makeFixture()
    const client = new McpStdioClient(
      { command: process.execPath, args: ['--no-env-file', script] },
      { name: 'fixture', cwd: dir }
    )
    try {
      await client.connect()
      const info = client.getTools().find((tool) => tool.name === 'fail')
      if (!info) throw new Error('missing fail tool')
      const tool = mcpToolToAgentTool(client, info)
      expect(tool.name).toBe('fail')
      expect(tool.label).toBe('MCP(fixture): fail')
      expect(tool.parameters).toEqual({ type: 'object', properties: {} })
      const result = await tool.execute('c1', {})
      expect(result.isError).toBe(true)
      expect(result.content[0]?.text).toBe('boom')
    } finally {
      await client.close()
    }
  })

  test('connect fails clearly for missing command', async () => {
    const client = new McpStdioClient(
      { command: '/definitely/not/a/real/command' },
      { name: 'missing', requestTimeoutMs: 1000 }
    )
    await expect(client.connect()).rejects.toThrow()
  })
})

test('close times out and force-kills a server that ignores SIGTERM', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kern-mcp-stubborn-'))
  tempDirs.push(dir)
  const script = join(dir, 'stubborn.ts')
  writeFileSync(
    script,
    `process.on('SIGTERM', () => {})
setInterval(() => {}, 1000)
const decoder = new TextDecoder()
let buffer = ''
function send(value) { process.stdout.write(JSON.stringify(value) + '\\n') }
function handle(line) {
  if (line.trim() === '') return
  const message = JSON.parse(line)
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'stubborn', version: '1' } } })
  } else if (message.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: message.id, result: { tools: [] } })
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
  )
  const client = new McpStdioClient(
    { command: process.execPath, args: ['--no-env-file', script] },
    { name: 'stubborn', cwd: dir }
  )
  await client.connect()
  const started = Date.now()
  await client.close()
  const elapsed = Date.now() - started
  expect(elapsed).toBeLessThan(5000)
})

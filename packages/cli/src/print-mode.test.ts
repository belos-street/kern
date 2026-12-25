import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fauxModel, fauxProvider, type Context, type FauxResponse } from '@kern/ai'
import type { AgentTool } from '@kern/agent'
import { AgentSession } from './agent-session.ts'
import { runPrintMode, toJsonEvent } from './print-mode.ts'
import { SessionManager } from './session-manager.ts'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kern-print-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

const model = fauxModel()

function createSession(responses: FauxResponse[], tools: AgentTool[] = []): AgentSession {
  const cwd = makeTempDir()
  const provider = fauxProvider({ responses })
  return new AgentSession({
    cwd,
    model,
    tools,
    systemPrompt: 'test',
    sessionManager: SessionManager.inMemory(cwd),
    streamFn: (streamModel: typeof model, context: Context, options?: { signal?: AbortSignal }) =>
      provider.stream(streamModel, context, options)
  })
}

describe('runPrintMode', () => {
  test('text mode streams assistant text to stdout', async () => {
    const session = createSession([{ content: [{ type: 'text', text: 'Hello world' }] }])
    const stdout: string[] = []
    const stderr: string[] = []

    const result = await runPrintMode(session, {
      mode: 'text',
      prompt: 'hi',
      stdout: (chunk) => stdout.push(chunk),
      stderr: (chunk) => stderr.push(chunk)
    })

    expect(stdout.join('')).toBe('Hello world\n')
    expect(stderr).toEqual([])
    expect(result.exitCode).toBe(0)
    session.dispose()
  })

  test('text mode reports model errors on stderr with exit code 1', async () => {
    const session = createSession([{ stopReason: 'error', errorMessage: 'boom' }])
    const stdout: string[] = []
    const stderr: string[] = []

    const result = await runPrintMode(session, {
      mode: 'text',
      prompt: 'hi',
      stdout: (chunk) => stdout.push(chunk),
      stderr: (chunk) => stderr.push(chunk)
    })

    expect(stdout).toEqual([])
    expect(stderr.join('')).toBe('Error: boom\n')
    expect(result.exitCode).toBe(1)
    session.dispose()
  })

  test('json mode emits one JSON event per line with tool execution events', async () => {
    const echoTool: AgentTool<{ value: string }> = {
      name: 'echo',
      label: 'Echo',
      description: 'Echo a value',
      parameters: {
        type: 'object',
        properties: { value: { type: 'string' } },
        required: ['value']
      },
      execute: async (_id, params) => ({
        content: [{ type: 'text', text: `echo:${String(params.value)}` }],
        details: undefined
      })
    }
    const session = createSession(
      [
        {
          content: [{ type: 'toolCall', id: 'call_1', name: 'echo', arguments: { value: 'x' } }]
        },
        { content: [{ type: 'text', text: 'All done' }] }
      ],
      [echoTool]
    )
    const stdout: string[] = []
    const stderr: string[] = []

    const result = await runPrintMode(session, {
      mode: 'json',
      prompt: 'go',
      stdout: (chunk) => stdout.push(chunk),
      stderr: (chunk) => stderr.push(chunk)
    })

    expect(result.exitCode).toBe(0)
    expect(stderr).toEqual([])
    const events = stdout
      .join('')
      .trim()
      .split('\n')
      .map(
        (line) =>
          JSON.parse(line) as { type: string; assistantMessageEvent?: Record<string, unknown> }
      )
    const types = events.map((event) => event.type)
    expect(types[0]).toBe('agent_start')
    expect(types.at(-1)).toBe('agent_end')
    expect(types).toContain('tool_execution_start')
    expect(types).toContain('tool_execution_end')
    expect(types).toContain('turn_end')

    const updates = events.filter((event) => event.type === 'message_update')
    expect(updates.length).toBeGreaterThan(0)
    for (const update of updates) {
      expect(update.assistantMessageEvent).toBeDefined()
      expect(update.assistantMessageEvent && 'partial' in update.assistantMessageEvent).toBe(false)
    }
    session.dispose()
  })

  test('toJsonEvent strips cumulative partial snapshots only from message updates', () => {
    const start = {
      type: 'agent_start' as const
    }
    expect(toJsonEvent(start)).toEqual(start)

    const partial = {
      role: 'assistant' as const,
      content: [],
      api: 'faux',
      provider: 'faux',
      model: 'm',
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
      stopReason: 'stop' as const,
      timestamp: 1
    }
    const update = toJsonEvent({
      type: 'message_update',
      message: partial,
      assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'hi', partial }
    }) as { assistantMessageEvent: Record<string, unknown> }

    expect(update.assistantMessageEvent).toEqual({
      type: 'text_delta',
      contentIndex: 0,
      delta: 'hi'
    })
  })
})

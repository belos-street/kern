import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  fauxModel,
  fauxProvider,
  type Context,
  type FauxResponse,
  type StreamOptions
} from '@kern/ai'
import { AgentSession } from './agent-session.ts'
import { SessionManager } from './session-manager.ts'

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kern-review-fixes-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function streamFnFor(responses: FauxResponse[], requests?: Context[]) {
  const provider = fauxProvider({
    responses,
    onRequest: (_model, context) => {
      requests?.push(context)
    }
  })
  return (model: ReturnType<typeof fauxModel>, context: Context, options?: StreamOptions) =>
    provider.stream(model, context, options)
}

describe('tool result pair normalization', () => {
  test('buildMessages inserts synthetic toolResult for orphan assistant toolCalls and drops orphans', () => {
    const dir = tempDir()
    const manager = SessionManager.inMemory(dir)
    manager.appendMessage({
      role: 'user',
      content: [{ type: 'text', text: 'go' }],
      timestamp: 1
    })
    manager.appendMessage({
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'true' } }],
      api: 'faux',
      provider: 'faux',
      model: 'faux',
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
      stopReason: 'toolUse',
      timestamp: 2
    })
    const messages = manager.buildMessages()
    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant', 'toolResult'])
    const toolResult = messages[2]
    expect(toolResult?.role === 'toolResult' ? toolResult.toolCallId : '').toBe('c1')
    expect(toolResult?.role === 'toolResult' ? toolResult.isError : false).toBe(true)
  })

  test('branchTo to an orphan toolCall entry yields paired messages', () => {
    const dir = tempDir()
    const manager = SessionManager.inMemory(dir)
    manager.appendMessage({
      role: 'user',
      content: [{ type: 'text', text: 'go' }],
      timestamp: 1
    })
    const toolCallId = manager.appendMessage({
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'true' } }],
      api: 'faux',
      provider: 'faux',
      model: 'faux',
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
      stopReason: 'toolUse',
      timestamp: 2
    })
    const session = new AgentSession({
      cwd: dir,
      model: fauxModel(),
      tools: [],
      sessionManager: manager,
      streamFn: streamFnFor([{ content: [{ type: 'text', text: 'ok' }] }])
    })
    session.branchTo(toolCallId)
    expect(session.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'toolResult'
    ])
    session.dispose()
  })
})

describe('AgentSession lifecycle fixes', () => {
  test('auto-compaction abort does not send the pending user prompt', async () => {
    const dir = tempDir()
    const smallModel = { ...fauxModel(), contextWindow: 1000 }
    const requests: Context[] = []
    const session = new AgentSession({
      cwd: dir,
      model: smallModel,
      tools: [],
      sessionManager: SessionManager.inMemory(dir),
      streamFn: streamFnFor(
        [
          {
            content: [{ type: 'text', text: 'first' }],
            usage: { input: 800, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 810 }
          },
          { content: [{ type: 'text', text: 'summary' }], delayMs: 5000 },
          { content: [{ type: 'text', text: 'should not be sent' }] }
        ],
        requests
      )
    })
    await session.prompt(`first ${'x'.repeat(500)}`)
    const pending = session.prompt('second prompt')
    const deadline = Date.now() + 1000
    while (requests.length < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    session.abort()
    await pending
    expect(requests).toHaveLength(2)
    expect(
      requests.some((request) =>
        request.messages.some(
          (message) =>
            message.role === 'user' &&
            typeof message.content === 'string' &&
            message.content.includes('second prompt')
        )
      )
    ).toBe(false)
    expect(session.lastCompactionError).toBeUndefined()
    session.dispose()
  })

  test('compact timeout covers streamFn promise and resets compacting state', async () => {
    const dir = tempDir()
    const manager = SessionManager.inMemory(dir)
    manager.appendMessage({
      role: 'user',
      content: [{ type: 'text', text: 'hello' }],
      timestamp: 1
    })
    const session = new AgentSession({
      cwd: dir,
      model: fauxModel(),
      tools: [],
      sessionManager: manager,
      streamFn: () => new Promise(() => {}) as never
    })
    const started = Date.now()
    await expect(session.compact({ timeoutMs: 40 })).rejects.toThrow('timed out')
    expect(Date.now() - started).toBeLessThan(1000)
    expect(session.isCompacting).toBe(false)
    session.dispose()
  })

  test('todo prompt is dynamic and clears after startNewSession', async () => {
    const dir = tempDir()
    const manager = SessionManager.inMemory(dir)
    manager.appendCustom('todo', [{ content: 'task A', status: 'pending' }])
    const requests: Context[] = []
    const session = new AgentSession({
      cwd: dir,
      model: fauxModel(),
      tools: [],
      sessionManager: manager,
      streamFn: streamFnFor(
        [
          { content: [{ type: 'text', text: 'one' }] },
          { content: [{ type: 'text', text: 'two' }] }
        ],
        requests
      )
    })
    await session.prompt('first')
    expect(requests[0]?.systemPrompt).toContain('task A')
    session.startNewSession()
    await session.prompt('second')
    expect(requests[1]?.systemPrompt).not.toContain('task A')
    session.dispose()
  })
})

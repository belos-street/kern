import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  fauxModel,
  fauxProvider,
  type Context,
  type FauxResponse,
  type StreamOptions
} from '@kern/ai'
import type { AgentMessage } from '@kern/agent'
import { AgentSession, createAgentSession } from './agent-session.ts'
import { SessionManager } from './session-manager.ts'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kern-agent-session-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

const model = fauxModel()

function createProvider(
  responses: FauxResponse[],
  requests?: Context[],
  optionsLog?: StreamOptions[]
) {
  const provider = fauxProvider({
    responses,
    onRequest: (_model, context) => {
      requests?.push(context)
    }
  })
  return (streamModel: typeof model, context: Context, options?: StreamOptions) => {
    if (optionsLog) optionsLog.push(options ?? {})
    return provider.stream(streamModel, context, options)
  }
}

describe('AgentSession', () => {
  test('persists finalized messages and restores history on resume', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'project')
    const sessionDir = join(dir, 'sessions')

    const sessionManager = SessionManager.create(cwd, { dir: sessionDir })
    const session = new AgentSession({
      cwd,
      model,
      tools: [],
      sessionManager,
      streamFn: createProvider([{ content: [{ type: 'text', text: 'hello' }] }])
    })

    await session.prompt('hi')
    expect(session.messages).toHaveLength(2)

    const file = sessionManager.getSessionFile()!
    const lines = readFileSync(file, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(3)
    expect(lines.map((line) => (JSON.parse(line) as { type: string }).type)).toEqual([
      'session',
      'message',
      'message'
    ])
    session.dispose()

    const requests: Context[] = []
    const resumedManager = SessionManager.open(file)
    const resumed = new AgentSession({
      cwd,
      model,
      tools: [],
      sessionManager: resumedManager,
      streamFn: createProvider([{ content: [{ type: 'text', text: 'again' }] }], requests)
    })

    expect(resumed.messages).toHaveLength(2)
    await resumed.prompt('next')
    expect(requests).toHaveLength(1)
    expect(requests[0]?.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user'
    ])
    expect(readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(5)
    resumed.dispose()
  })

  test('does not persist or replay error or aborted assistant messages', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'project')
    const sessionManager = SessionManager.create(cwd, { dir: join(dir, 'sessions') })
    const requests: Context[] = []
    const session = new AgentSession({
      cwd,
      model,
      tools: [],
      sessionManager,
      streamFn: createProvider(
        [
          {
            content: [{ type: 'text', text: 'partial' }],
            stopReason: 'error',
            errorMessage: 'boom'
          },
          { content: [{ type: 'text', text: 'recovered' }] }
        ],
        requests
      )
    })

    await session.prompt('hi')
    expect(session.messages.map((message) => message.role)).toEqual(['user', 'assistant'])
    expect(sessionManager.buildMessages().map((message) => message.role)).toEqual(['user'])

    await session.prompt('retry')
    expect(requests).toHaveLength(2)
    expect(requests[1]?.messages.map((message) => message.role)).toEqual(['user', 'user'])

    const abortRequests: Context[] = []
    const abortSession = new AgentSession({
      cwd,
      model,
      tools: [],
      sessionManager: SessionManager.inMemory(cwd),
      streamFn: createProvider(
        [
          { content: [{ type: 'text', text: 'slow' }], delayMs: 500 },
          { content: [{ type: 'text', text: 'after abort' }] }
        ],
        abortRequests
      )
    })
    const run = abortSession.prompt('slow')
    await Bun.sleep(5)
    abortSession.abort()
    await run
    expect(abortSession.messages.at(-1)).toMatchObject({ role: 'assistant', stopReason: 'aborted' })
    expect(abortSession.sessionManager.buildMessages().map((message) => message.role)).toEqual([
      'user'
    ])
    await abortSession.prompt('again')
    expect(abortRequests[1]?.messages.map((message) => message.role)).toEqual(['user', 'user'])
    session.dispose()
    abortSession.dispose()
  })

  test('compact summarizes context, persists a compaction entry and reloads agent messages', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'project')
    const sessionDir = join(dir, 'sessions')
    const requests: Context[] = []
    const optionLog: StreamOptions[] = []
    const session = new AgentSession({
      cwd,
      model,
      tools: [],
      sessionManager: SessionManager.create(cwd, { dir: sessionDir }),
      streamFn: createProvider(
        [
          { content: [{ type: 'text', text: 'first answer' }] },
          { content: [{ type: 'text', text: 'SUMMARY-TEXT' }] }
        ],
        requests,
        optionLog
      )
    })
    await session.prompt('hello')
    const file = session.sessionManager.getSessionFile()!

    const result = await session.compact()
    expect(result.summary).toBe('SUMMARY-TEXT')
    expect(result.firstKeptEntryId).toBeNull()
    expect(result.tokensBefore).toBeGreaterThan(0)

    // 第二次请求是摘要请求：不带 tools，只有一条 user transcript，且显式关闭思考
    expect(requests).toHaveLength(2)
    expect(optionLog[1]).toMatchObject({ maxTokens: 2048, reasoningEffort: 'off' })
    expect(requests[1]?.tools).toBeUndefined()
    expect(requests[1]?.messages).toHaveLength(1)
    expect(requests[1]?.messages[0]).toMatchObject({ role: 'user' })
    expect(JSON.stringify(requests[1]?.messages[0])).toContain('hello')

    // 落盘 compaction entry 且 agent 上下文重建为摘要消息
    expect(session.sessionManager.getBranch().at(-1)).toMatchObject({
      type: 'compaction',
      summary: 'SUMMARY-TEXT',
      firstKeptEntryId: null
    })
    expect(session.messages).toEqual(session.sessionManager.buildMessages())
    expect(session.messages).toHaveLength(1)
    expect(session.messages[0]).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: '前情摘要：\nSUMMARY-TEXT' }]
    })
    const lines = readFileSync(file, 'utf8').trim().split('\n')
    expect(lines.map((line) => (JSON.parse(line) as { type: string }).type)).toEqual([
      'session',
      'message',
      'message',
      'compaction'
    ])
    expect(SessionManager.open(file).buildMessages()).toEqual(session.messages)
    session.dispose()
  })

  test('compact keeps a safe recent boundary when the conversation is large', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'project')
    const smallModel = { ...fauxModel(), contextWindow: 2000 }
    const sessionManager = SessionManager.inMemory(cwd)
    const longUser: AgentMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'u'.repeat(3000) }],
      timestamp: 1
    }
    const longAssistant: AgentMessage = {
      role: 'assistant',
      content: [{ type: 'text', text: 'a'.repeat(3000) }],
      api: 'faux',
      provider: 'faux',
      model: 'faux-1',
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 },
      stopReason: 'stop',
      timestamp: 2
    }
    const recentUser: AgentMessage = {
      role: 'user',
      content: [{ type: 'text', text: 'recent question' }],
      timestamp: 3
    }
    sessionManager.appendMessage(longUser)
    sessionManager.appendMessage(longAssistant)
    const recentId = sessionManager.appendMessage(recentUser)
    const requests: Context[] = []
    const session = new AgentSession({
      cwd,
      model: smallModel,
      tools: [],
      sessionManager,
      streamFn: createProvider([{ content: [{ type: 'text', text: 'KEPT-SUMMARY' }] }], requests)
    })

    const result = await session.compact()
    expect(result.firstKeptEntryId).toBe(recentId)
    expect(session.messages).toHaveLength(2)
    expect(session.messages[0]).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: '前情摘要：\nKEPT-SUMMARY' }]
    })
    expect(session.messages[1]).toEqual(recentUser)
    // 摘要请求只包含边界之前的旧消息（预算截断后保留最近的旧 assistant 内容）
    expect(JSON.stringify(requests[0]?.messages)).toContain('aaaa')
    expect(JSON.stringify(requests[0]?.messages)).not.toContain('recent question')
    session.dispose()
  })

  test('compact failure leaves session state untouched and conversation continues', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'project')
    const sessionManager = SessionManager.create(cwd, { dir: join(dir, 'sessions') })
    const file = sessionManager.getSessionFile()!
    const requests: Context[] = []
    const session = new AgentSession({
      cwd,
      model,
      tools: [],
      sessionManager,
      streamFn: createProvider(
        [
          { content: [{ type: 'text', text: 'first' }] },
          { stopReason: 'error', errorMessage: 'summary boom' },
          { content: [{ type: 'text', text: 'recovered' }] }
        ],
        requests
      )
    })
    await session.prompt('hi')
    const entriesBefore = session.sessionManager.getAllEntries()
    const leafBefore = session.sessionManager.getLeafId()
    const messagesBefore = session.messages
    const fileBefore = readFileSync(file, 'utf8')

    await expect(session.compact()).rejects.toThrow('summary boom')
    expect(session.sessionManager.getAllEntries()).toEqual(entriesBefore)
    expect(session.sessionManager.getLeafId()).toBe(leafBefore)
    expect(session.messages).toEqual(messagesBefore)
    expect(readFileSync(file, 'utf8')).toBe(fileBefore)

    await session.prompt('again')
    expect(requests).toHaveLength(3)
    expect(requests[2]?.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user'
    ])
    expect(session.sessionManager.getBranch().some((entry) => entry.type === 'compaction')).toBe(
      false
    )
    session.dispose()
  })

  test('auto-compacts once before prompt when last usage exceeds 75% of context window', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'project')
    const smallModel = { ...fauxModel(), contextWindow: 1000 }
    const sessionManager = SessionManager.create(cwd, { dir: join(dir, 'sessions') })
    const requests: Context[] = []
    const session = new AgentSession({
      cwd,
      model: smallModel,
      tools: [],
      sessionManager,
      streamFn: createProvider(
        [
          {
            content: [{ type: 'text', text: 'first' }],
            usage: { input: 800, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 810 }
          },
          { content: [{ type: 'text', text: 'AUTO-SUMMARY' }] },
          { content: [{ type: 'text', text: 'second' }] },
          { content: [{ type: 'text', text: 'third' }] }
        ],
        requests
      )
    })
    await session.prompt(`first prompt ${'x'.repeat(500)}`)
    expect(requests).toHaveLength(1)

    await session.prompt('second prompt')
    // 第二次 prompt 前插入一次摘要请求，再加正常对话请求
    expect(requests).toHaveLength(3)
    expect(JSON.stringify(requests[1]?.systemPrompt)).toContain('压缩')
    const secondRequest = requests[2]
    expect(secondRequest?.messages.map((message) => message.role)).toEqual(['user', 'user'])
    expect(JSON.stringify(secondRequest?.messages[0])).toContain('前情摘要：\\nAUTO-SUMMARY')
    expect(
      session.sessionManager.getBranch().filter((entry) => entry.type === 'compaction')
    ).toHaveLength(1)

    await session.prompt('third prompt')
    expect(requests).toHaveLength(4)
    session.dispose()
  })

  test('auto-compaction failure records error and still sends the user prompt', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'project')
    const smallModel = { ...fauxModel(), contextWindow: 1000 }
    const requests: Context[] = []
    const session = new AgentSession({
      cwd,
      model: smallModel,
      tools: [],
      sessionManager: SessionManager.inMemory(cwd),
      streamFn: createProvider(
        [
          {
            content: [{ type: 'text', text: 'first' }],
            usage: { input: 900, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 910 }
          },
          { stopReason: 'error', errorMessage: 'auto summary failed' },
          { content: [{ type: 'text', text: 'still works' }] }
        ],
        requests
      )
    })
    await session.prompt(`first ${'x'.repeat(700)}`)
    await session.prompt('second')
    expect(session.lastCompactionError).toBe('auto summary failed')
    expect(requests).toHaveLength(3)
    expect(requests[2]?.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user'
    ])
    expect(session.messages.at(-1)).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'still works' }]
    })
    session.dispose()
  })

  test('auto-compaction skips when fixed overhead alone exceeds the threshold', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'project')
    const smallModel = { ...fauxModel(), contextWindow: 1000 }
    const requests: Context[] = []
    const session = new AgentSession({
      cwd,
      model: smallModel,
      tools: [],
      sessionManager: SessionManager.inMemory(cwd),
      streamFn: createProvider(
        [
          {
            content: [{ type: 'text', text: 'first' }],
            usage: { input: 900, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 910 }
          },
          { content: [{ type: 'text', text: 'second' }] }
        ],
        requests
      )
    })
    await session.prompt('hi')
    await session.prompt('again')
    expect(requests).toHaveLength(2)
    expect(session.sessionManager.getBranch().some((entry) => entry.type === 'compaction')).toBe(
      false
    )
    session.dispose()
  })

  test('compact can be aborted or timed out with zero side effects', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'project')
    for (const mode of ['abort', 'timeout'] as const) {
      const sessionManager = SessionManager.inMemory(cwd)
      const session = new AgentSession({
        cwd,
        model,
        tools: [],
        sessionManager,
        streamFn: createProvider([
          { content: [{ type: 'text', text: 'first' }] },
          { content: [{ type: 'text', text: 'late summary' }], delayMs: 500 }
        ])
      })
      await session.prompt('hi')
      const beforeMessages = session.messages
      const beforeLeaf = sessionManager.getLeafId()
      const pending = session.compact(mode === 'timeout' ? { timeoutMs: 20 } : {})
      expect(session.isCompacting).toBe(true)
      if (mode === 'abort') {
        await Bun.sleep(5)
        session.abort()
      }
      await expect(pending).rejects.toThrow(mode === 'abort' ? 'Compaction aborted' : 'timed out')
      expect(session.isCompacting).toBe(false)
      expect(session.messages).toEqual(beforeMessages)
      expect(sessionManager.getLeafId()).toBe(beforeLeaf)
      expect(sessionManager.getBranch().some((entry) => entry.type === 'compaction')).toBe(false)
      session.dispose()
    }
  })

  test('compact rejects length-truncated summary and leaves state untouched', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'project')
    const sessionManager = SessionManager.inMemory(cwd)
    const session = new AgentSession({
      cwd,
      model,
      tools: [],
      sessionManager,
      streamFn: createProvider([
        { content: [{ type: 'text', text: 'first' }] },
        { content: [{ type: 'text', text: 'cut off' }], stopReason: 'length' }
      ])
    })
    await session.prompt('hi')
    const beforeMessages = session.messages
    await expect(session.compact()).rejects.toThrow('maxTokens limit')
    expect(session.messages).toEqual(beforeMessages)
    expect(sessionManager.getBranch().some((entry) => entry.type === 'compaction')).toBe(false)
    session.dispose()
  })

  test('compacting guards reject concurrent prompt, branch, fork, new session and compact calls', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'project')
    const sessionManager = SessionManager.inMemory(cwd)
    const session = new AgentSession({
      cwd,
      model,
      tools: [],
      sessionManager,
      streamFn: createProvider([
        { content: [{ type: 'text', text: 'first' }] },
        { content: [{ type: 'text', text: 'SLOW-SUMMARY' }], delayMs: 40 }
      ])
    })
    await session.prompt('hi')
    const firstEntryId = sessionManager.getBranch()[0]!.id
    const beforeMessages = session.messages
    const pending = session.compact()
    expect(session.isCompacting).toBe(true)
    await expect(session.prompt('concurrent')).rejects.toThrow('currently compacting')
    expect(() => session.startNewSession()).toThrow('while compacting')
    expect(() => session.forkSession()).toThrow('while compacting')
    expect(() => session.branchTo(firstEntryId)).toThrow('while compacting')
    await expect(session.compact()).rejects.toThrow('already in progress')
    await pending
    expect(session.isCompacting).toBe(false)
    expect(beforeMessages).not.toEqual(session.messages)
    expect(sessionManager.getBranch().some((entry) => entry.type === 'compaction')).toBe(true)
    session.dispose()
  })

  test('branchTo switches leaf and reloads agent context from the selected branch', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'project')
    const session = new AgentSession({
      cwd,
      model,
      tools: [],
      sessionManager: SessionManager.inMemory(cwd),
      streamFn: createProvider([
        { content: [{ type: 'text', text: 'one' }] },
        { content: [{ type: 'text', text: 'two' }] },
        { content: [{ type: 'text', text: 'three' }] }
      ])
    })
    await session.prompt('first')
    const firstAssistantId = session.sessionManager.getLeafId()!
    await session.prompt('second')
    expect(session.messages).toHaveLength(4)

    session.branchTo(firstAssistantId)
    expect(session.sessionManager.getLeafId()).toBe(firstAssistantId)
    expect(session.messages).toEqual(session.sessionManager.buildMessages())
    expect(session.messages).toHaveLength(2)
    expect(session.sessionManager.getAllEntries()).toHaveLength(4)

    await session.prompt('third')
    expect(session.sessionManager.buildMessages().map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant'
    ])
    expect(JSON.stringify(session.messages.at(-2))).toContain('third')
    expect(session.sessionManager.getAllEntries()).toHaveLength(6)
    expect(() => session.branchTo('missing')).toThrow('Unknown session entry: missing')
    session.dispose()
  })

  test('forkSession copies branch to a new session file and continues there', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'project')
    const sessionDir = join(dir, 'sessions')
    const session = new AgentSession({
      cwd,
      model,
      tools: [],
      sessionManager: SessionManager.create(cwd, { dir: sessionDir }),
      streamFn: createProvider([
        { content: [{ type: 'text', text: 'one' }] },
        { content: [{ type: 'text', text: 'forked' }] }
      ])
    })
    await session.prompt('first')
    const oldFile = session.sessionManager.getSessionFile()!
    const oldContent = readFileSync(oldFile, 'utf8')
    const oldMessages = session.messages

    const forked = session.forkSession()
    const newFile = forked.getSessionFile()!
    expect(newFile).not.toBe(oldFile)
    expect(forked.header.parentSession).toBe(oldFile)
    expect(session.sessionManager).toBe(forked)
    expect(session.messages).toEqual(oldMessages)
    expect(session.messages).toEqual(forked.buildMessages())

    await session.prompt('second')
    expect(session.sessionManager.getSessionFile()).toBe(newFile)
    expect(readFileSync(oldFile, 'utf8')).toBe(oldContent)
    expect(readFileSync(newFile, 'utf8')).toContain('forked')
    session.dispose()
  })

  test('startNewSession clears context and switches to a new session file', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'project')
    const sessionDir = join(dir, 'sessions')
    const session = new AgentSession({
      cwd,
      model,
      tools: [],
      sessionManager: SessionManager.create(cwd, { dir: sessionDir }),
      streamFn: createProvider([
        { content: [{ type: 'text', text: 'first' }] },
        { content: [{ type: 'text', text: 'second' }] }
      ])
    })

    await session.prompt('hello')
    const oldFile = session.sessionManager.getSessionFile()!
    const oldContent = readFileSync(oldFile, 'utf8')

    session.startNewSession()
    const newFile = session.sessionManager.getSessionFile()!
    expect(newFile).not.toBe(oldFile)
    expect(session.messages).toEqual([])
    expect(session.sessionManager.buildMessages()).toEqual([])

    await session.prompt('again')
    expect(session.sessionManager.buildMessages().map((message) => message.role)).toEqual([
      'user',
      'assistant'
    ])
    expect(readFileSync(oldFile, 'utf8')).toBe(oldContent)
    expect(readFileSync(newFile, 'utf8')).toContain('second')
    expect(SessionManager.open(oldFile).buildMessages()).toHaveLength(2)
    session.dispose()
  })

  test('builds a default system prompt that mentions cwd and built-in tools', async () => {
    const dir = makeTempDir()
    const cwd = join(dir, 'project')
    const session = createAgentSession({
      cwd,
      model,
      sessionManager: SessionManager.inMemory(cwd),
      streamFn: createProvider([{ content: [{ type: 'text', text: 'ok' }] }])
    })

    const systemPrompt = session.agent.state.systemPrompt
    expect(systemPrompt).toContain(`<cwd>${cwd}</cwd>`)
    expect(systemPrompt).toContain('- read:')
    expect(systemPrompt).toContain('- bash:')
    expect(session.agent.state.tools.map((tool) => tool.name)).toEqual([
      'read',
      'write',
      'edit',
      'bash'
    ])
    session.dispose()
  })
})

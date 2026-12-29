import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fauxModel, fauxProvider, type Context, type FauxResponse } from '@kern/ai'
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

function createProvider(responses: FauxResponse[], requests?: Context[]) {
  const provider = fauxProvider({
    responses,
    onRequest: (_model, context) => {
      requests?.push(context)
    }
  })
  return (streamModel: typeof model, context: Context, options?: { signal?: AbortSignal }) =>
    provider.stream(streamModel, context, options)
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

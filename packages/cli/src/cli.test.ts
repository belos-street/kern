import { afterEach, describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  applyDefaultReasoningEffort,
  buildOpenAICompatibleHeaders,
  createMutableProviderHeaders,
  parseArgs
} from './cli.ts'

const cliPath = join(import.meta.dir, 'cli.ts')

const tempDirs: string[] = []
let activeServer: ReturnType<typeof Bun.serve> | undefined

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kern-cli-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  activeServer?.stop(true)
  activeServer = undefined
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function sseResponse(chunks: unknown[]): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    }
  })
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

interface MockRequest {
  body: {
    model: string
    messages: Array<{ role: string; content?: string | null; tool_calls?: unknown[] }>
    tools?: Array<{ function: { name: string } }>
  }
}

function startMockServer(onRequest: (request: MockRequest) => Response): string {
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (request.method !== 'POST') return new Response('not found', { status: 404 })
      const body = (await request.json()) as MockRequest['body']
      return onRequest({ body })
    }
  })
  activeServer = server
  return `http://127.0.0.1:${server.port}/v1`
}

function buildCliEnv(
  hostEnv: Record<string, string | undefined> = process.env,
  overrides: Record<string, string | undefined> = {}
): Record<string, string> {
  const mergedEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(hostEnv)) {
    if (value === undefined) continue
    if (key === 'NO_COLOR' || key === 'FORCE_COLOR' || key === 'TERM' || key === 'CI') continue
    if (
      key === 'DEFAULT_MODEL' ||
      key.startsWith('KERN_') ||
      key.startsWith('OPENAI_') ||
      key.startsWith('OPENCODE_') ||
      key.startsWith('LOCAL_')
    ) {
      continue
    }
    mergedEnv[key] = value
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete mergedEnv[key]
    else mergedEnv[key] = value
  }
  return mergedEnv
}

async function runCli(argv: string[], env: Record<string, string | undefined> = {}) {
  // 子进程 cwd 用空临时目录并禁用 .env 加载，避免仓库根真实 .env 污染测试。
  const proc = Bun.spawn(['bun', cliPath, ...argv], {
    stdout: 'pipe',
    stderr: 'pipe',
    cwd: makeTempDir(),
    env: { ...buildCliEnv(process.env, env), KERN_DISABLE_ENV_FILES: '1' }
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited
  ])
  return { stdout, stderr, exitCode }
}

function findSessionFiles(sessionDir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(sessionDir, { withFileTypes: true })) {
    const path = join(sessionDir, entry.name)
    if (entry.isDirectory()) files.push(...findSessionFiles(path))
    else if (entry.name.endsWith('.jsonl')) files.push(path)
  }
  return files
}

describe('buildOpenAICompatibleHeaders', () => {
  test('always sends kern User-Agent and adds session header only for OpenCode hosts', () => {
    expect(
      buildOpenAICompatibleHeaders(
        'https://opencode.ai/inference/go/openai/v1',
        'session-1',
        '0.2.0'
      )
    ).toEqual({
      'User-Agent': 'kern/0.2.0',
      'x-opencode-session': 'session-1'
    })
    expect(
      buildOpenAICompatibleHeaders('https://api.deepseek.com/v1', 'session-1', '0.2.0')
    ).toEqual({
      'User-Agent': 'kern/0.2.0'
    })
    expect(buildOpenAICompatibleHeaders('not a url', 'session-1', '0.2.0')).toEqual({
      'User-Agent': 'kern/0.2.0'
    })
  })

  test('default reasoning effort does not override an explicit per-request effort', () => {
    expect(applyDefaultReasoningEffort(undefined, 'high')).toEqual({ reasoningEffort: 'high' })
    expect(applyDefaultReasoningEffort({ maxTokens: 10 }, undefined)).toEqual({ maxTokens: 10 })
    expect(applyDefaultReasoningEffort({ maxTokens: 10, reasoningEffort: 'off' }, 'high')).toEqual({
      maxTokens: 10,
      reasoningEffort: 'off'
    })
  })

  test('mutable provider headers follow active session changes for OpenCode hosts', () => {
    const state = createMutableProviderHeaders(
      'https://opencode.ai/inference/go/openai/v1',
      'session-1'
    )
    expect(state.headers['x-opencode-session']).toBe('session-1')
    expect(state.headers['User-Agent']).toMatch(/^kern\//)
    const sameReference = state.headers
    state.setSessionId('session-2')
    expect(state.headers).toBe(sameReference)
    expect(state.headers['x-opencode-session']).toBe('session-2')

    const nonOpenCode = createMutableProviderHeaders('https://api.deepseek.com/v1', 'session-1')
    expect(nonOpenCode.headers['x-opencode-session']).toBeUndefined()
    nonOpenCode.setSessionId('session-2')
    expect(nonOpenCode.headers['x-opencode-session']).toBeUndefined()
    expect(nonOpenCode.headers['User-Agent']).toMatch(/^kern\//)
  })
})

describe('buildCliEnv', () => {
  test('strips host color and kern variables before applying overrides', () => {
    const env = buildCliEnv(
      {
        NO_COLOR: '1',
        FORCE_COLOR: '0',
        TERM: 'dumb',
        CI: 'true',
        KERN_MODEL: 'host-model',
        OPENAI_API_KEY: 'host-key',
        LOCAL_MODEL: 'host-local',
        DEFAULT_MODEL: 'host-default',
        PATH: '/bin'
      },
      { FORCE_COLOR: '1', KERN_SESSION_DIR: '/tmp/sessions' }
    )
    expect(env).toEqual({
      PATH: '/bin',
      FORCE_COLOR: '1',
      KERN_SESSION_DIR: '/tmp/sessions'
    })
  })
})

describe('parseArgs precedence', () => {
  test('explicit --json or --mode is not overridden by -p regardless of order', () => {
    expect(parseArgs(['--json', '-p', 'hi']).mode).toBe('json')
    expect(parseArgs(['-p', '--json', 'hi']).mode).toBe('json')
    expect(parseArgs(['--mode', 'json', '--print', 'hi']).mode).toBe('json')
    expect(parseArgs(['--json', '--mode', 'text', 'hi']).mode).toBe('text')
    expect(parseArgs(['-p', 'hi']).mode).toBe('text')
  })

  test('parses --max-turns and rejects non-positive values', () => {
    expect(parseArgs(['--max-turns', '20', 'hi']).maxTurns).toBe(20)
    expect(parseArgs(['hi']).maxTurns).toBeUndefined()
    expect(() => parseArgs(['--max-turns', '0', 'hi'])).toThrow('Invalid --max-turns')
    expect(() => parseArgs(['--max-turns', 'abc', 'hi'])).toThrow('Invalid --max-turns')
  })

  test('parses -c and --continue flags', () => {
    expect(parseArgs(['-c', '-p', 'hi']).continueSession).toBe(true)
    expect(parseArgs(['--continue', '-p', 'hi']).continueSession).toBe(true)
    expect(parseArgs(['-p', 'hi']).continueSession).toBe(false)
  })

  test('parses version, tui aliases and context window', () => {
    expect(parseArgs(['-v']).version).toBe(true)
    expect(parseArgs(['--version']).version).toBe(true)
    expect(parseArgs(['-tui']).interactive).toBe(true)
    expect(parseArgs(['--tui']).interactive).toBe(true)
    expect(parseArgs(['--context-window', '498779', '-p', 'hi']).contextWindow).toBe(498779)
    expect(() => parseArgs(['--context-window', '0', '-p', 'hi'])).toThrow(
      'Invalid --context-window'
    )
    expect(() => parseArgs(['--context-window', 'abc', '-p', 'hi'])).toThrow(
      'Invalid --context-window'
    )
  })

  test('parses --local, --choose, --trust-project-extensions and --reasoning-effort', () => {
    expect(parseArgs(['--local']).local).toBe(true)
    expect(parseArgs(['--choose']).choose).toBe(true)
    expect(parseArgs(['--trust-project-extensions']).trustProjectExtensions).toBe(true)
    expect(parseArgs(['--reasoning-effort', 'high', '-p', 'hi']).reasoningEffort).toBe('high')
    expect(parseArgs(['--reasoning-effort', 'off', '-p', 'hi']).reasoningEffort).toBe('off')
    expect(() => parseArgs(['--reasoning-effort', 'turbo', '-p', 'hi'])).toThrow(
      'Invalid --reasoning-effort'
    )
  })
})

describe('CLI', () => {
  test('--json runs a tool-calling task end-to-end and persists the session', async () => {
    const workDir = makeTempDir()
    const projectDir = join(workDir, 'project')
    const sessionDir = join(workDir, 'sessions')
    mkdirSync(projectDir, { recursive: true })

    const requests: MockRequest[] = []
    const baseUrl = startMockServer((request) => {
      requests.push(request)
      const hasToolResult = request.body.messages.some((message) => message.role === 'tool')
      if (!hasToolResult) {
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_1',
                      type: 'function',
                      function: {
                        name: 'bash',
                        arguments: JSON.stringify({ command: 'echo from-tool' })
                      }
                    }
                  ]
                }
              }
            ]
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
        ])
      }
      return sseResponse([
        { choices: [{ delta: { content: 'All done' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] }
      ])
    })

    const result = await runCli(
      [
        '--json',
        '--base-url',
        baseUrl,
        '--api-key',
        'test-key',
        '--model',
        'mock-model',
        '--cwd',
        projectDir,
        'run',
        'a',
        'tool'
      ],
      { KERN_SESSION_DIR: sessionDir }
    )

    expect(result.stderr).toBe('')
    expect(result.exitCode).toBe(0)
    const events = result.stdout
      .trim()
      .split('\n')
      .map(
        (line) =>
          JSON.parse(line) as {
            type: string
            assistantMessageEvent?: { type?: string; delta?: string }
          }
      )
    const types = events.map((event) => event.type)
    expect(types[0]).toBe('agent_start')
    expect(types.at(-1)).toBe('agent_end')
    expect(types).toContain('tool_execution_start')
    expect(types).toContain('tool_execution_end')
    expect(
      events.some(
        (event) =>
          event.type === 'message_update' &&
          event.assistantMessageEvent?.type === 'text_delta' &&
          event.assistantMessageEvent.delta === 'All done'
      )
    ).toBe(true)

    expect(requests).toHaveLength(2)
    expect(requests[0]?.body.messages[0]?.role).toBe('system')
    expect(requests[0]?.body.messages[0]?.content).toContain(projectDir)
    expect(requests[0]?.body.tools?.map((tool) => tool.function.name)).toEqual([
      'read',
      'write',
      'edit',
      'bash',
      'glob',
      'ls',
      'grep',
      'web_fetch',
      'todo_write'
    ])
    expect(requests[0]?.body.messages[1]).toMatchObject({ role: 'user', content: 'run a tool' })
    expect(requests[1]?.body.messages.find((message) => message.role === 'tool')).toMatchObject({
      role: 'tool',
      content: 'from-tool'
    })

    const sessionFiles = findSessionFiles(sessionDir)
    expect(sessionFiles).toHaveLength(1)
    const lines = readFileSync(sessionFiles[0]!, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; cwd?: string; message?: { role: string } })
    expect(lines[0]).toMatchObject({ type: 'session', cwd: projectDir })
    expect(lines.slice(1).map((entry) => entry.message?.role)).toEqual([
      'user',
      'assistant',
      'toolResult',
      'assistant'
    ])
  })

  test('print mode writes final text and --session resumes prior context', async () => {
    const workDir = makeTempDir()
    const projectDir = join(workDir, 'project')
    const sessionDir = join(workDir, 'sessions')
    mkdirSync(projectDir, { recursive: true })

    const requests: MockRequest[] = []
    const baseUrl = startMockServer((request) => {
      requests.push(request)
      return sseResponse([
        { choices: [{ delta: { content: 'Hello from mock' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] }
      ])
    })

    const baseArgs = ['--base-url', baseUrl, '--api-key', 'k', '--model', 'm', '--cwd', projectDir]
    const first = await runCli([...baseArgs, '-p', 'say hi'], { KERN_SESSION_DIR: sessionDir })
    expect(first.stderr).toBe('')
    expect(first.exitCode).toBe(0)
    expect(first.stdout).toBe('Hello from mock\n')

    const sessionFiles = findSessionFiles(sessionDir)
    expect(sessionFiles).toHaveLength(1)

    const second = await runCli(
      [
        '--base-url',
        baseUrl,
        '--api-key',
        'k',
        '--model',
        'm',
        '--session',
        sessionFiles[0]!,
        '-p',
        'follow up'
      ],
      { KERN_SESSION_DIR: sessionDir }
    )
    expect(second.stderr).toBe('')
    expect(second.exitCode).toBe(0)
    expect(second.stdout).toBe('Hello from mock\n')

    expect(requests).toHaveLength(2)
    expect(requests[1]?.body.messages.map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'user'
    ])
  })

  test('--continue resumes the latest session for the cwd across CLI calls', async () => {
    const workDir = makeTempDir()
    const projectDir = join(workDir, 'project')
    const sessionDir = join(workDir, 'sessions')
    mkdirSync(projectDir, { recursive: true })

    const requests: MockRequest[] = []
    const baseUrl = startMockServer((request) => {
      requests.push(request)
      return sseResponse([
        { choices: [{ delta: { content: 'Mock reply' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] }
      ])
    })
    const baseArgs = ['--base-url', baseUrl, '--api-key', 'k', '--model', 'm', '--cwd', projectDir]

    const first = await runCli([...baseArgs, '-p', 'first question'], {
      KERN_SESSION_DIR: sessionDir
    })
    expect(first.exitCode).toBe(0)
    expect(first.stderr).toBe('')
    const filesAfterFirst = findSessionFiles(sessionDir)
    expect(filesAfterFirst).toHaveLength(1)

    const second = await runCli([...baseArgs, '--continue', '-p', 'second question'], {
      KERN_SESSION_DIR: sessionDir
    })
    expect(second.exitCode).toBe(0)
    expect(second.stderr).toBe('')
    expect(second.stdout).toBe('Mock reply\n')
    expect(findSessionFiles(sessionDir)).toEqual(filesAfterFirst)

    expect(requests).toHaveLength(2)
    expect(requests[1]?.body.messages.map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'user'
    ])
    expect(requests[1]?.body.messages[1]?.content).toBe('first question')
    expect(requests[1]?.body.messages[2]?.content).toBe('Mock reply')
    expect(requests[1]?.body.messages[3]?.content).toBe('second question')
  })

  test('--continue starts a new session when no history exists and notifies stderr', async () => {
    const workDir = makeTempDir()
    const projectDir = join(workDir, 'fresh-project')
    const sessionDir = join(workDir, 'sessions')
    mkdirSync(projectDir, { recursive: true })
    const baseUrl = startMockServer(() =>
      sseResponse([
        { choices: [{ delta: { content: 'fresh' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] }
      ])
    )

    const result = await runCli(
      [
        '--continue',
        '--base-url',
        baseUrl,
        '--api-key',
        'k',
        '--model',
        'm',
        '--cwd',
        projectDir,
        '-p',
        'hello'
      ],
      { KERN_SESSION_DIR: sessionDir }
    )
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe('fresh\n')
    expect(result.stderr).toContain('未找到当前目录的历史会话')
    expect(findSessionFiles(sessionDir)).toHaveLength(1)
  })

  test('--continue conflicts with --session and exits 1 without creating sessions', async () => {
    const workDir = makeTempDir()
    const sessionDir = join(workDir, 'sessions')
    const result = await runCli(
      ['--continue', '--session', '/tmp/does-not-matter.jsonl', '-p', 'hi'],
      { KERN_SESSION_DIR: sessionDir }
    )
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('--continue')
    expect(result.stderr).toContain('--session')
    expect(existsSync(sessionDir)).toBe(false)
  })

  test('--continue skips corrupt session files with warnings and resumes an older valid one', async () => {
    const workDir = makeTempDir()
    const projectDir = join(workDir, 'project')
    const sessionDir = join(workDir, 'sessions')
    mkdirSync(projectDir, { recursive: true })

    const requests: MockRequest[] = []
    const baseUrl = startMockServer((request) => {
      requests.push(request)
      return sseResponse([
        { choices: [{ delta: { content: 'old reply' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] }
      ])
    })
    const baseArgs = ['--base-url', baseUrl, '--api-key', 'k', '--model', 'm', '--cwd', projectDir]

    const first = await runCli([...baseArgs, '-p', 'older question'], {
      KERN_SESSION_DIR: sessionDir
    })
    expect(first.exitCode).toBe(0)
    const validFile = findSessionFiles(sessionDir)[0]!
    const oldTime = new Date(Date.now() - 10_000)
    utimesSync(validFile, oldTime, oldTime)

    const dir = dirname(validFile)
    const corruptHeader = join(dir, 'corrupt-header.jsonl')
    writeFileSync(corruptHeader, 'not json at all\n', 'utf8')
    const corruptBody = join(dir, 'corrupt-body.jsonl')
    writeFileSync(
      corruptBody,
      `${JSON.stringify({
        type: 'session',
        version: 2,
        id: 'corrupt-body',
        timestamp: new Date().toISOString(),
        cwd: projectDir
      })}\n${JSON.stringify({
        type: 'message',
        id: 'bad',
        parentId: null,
        timestamp: new Date().toISOString(),
        message: null
      })}\n`,
      'utf8'
    )
    const newer = new Date()
    utimesSync(corruptHeader, newer, newer)
    utimesSync(corruptBody, newer, newer)

    const second = await runCli([...baseArgs, '--continue', '-p', 'resume me'], {
      KERN_SESSION_DIR: sessionDir
    })
    expect(second.exitCode).toBe(0)
    expect(second.stdout).toBe('old reply\n')
    expect(second.stderr).toContain('跳过损坏的会话文件')
    expect(second.stderr).toContain('corrupt-header.jsonl')
    expect(second.stderr).toContain('corrupt-body.jsonl')
    expect(requests).toHaveLength(2)
    expect(requests[1]?.body.messages.map((message) => message.role)).toEqual([
      'system',
      'user',
      'assistant',
      'user'
    ])
    expect(requests[1]?.body.messages[1]?.content).toBe('older question')
  })

  test('local server mode supports DEFAULT_MODEL from .env and --no-api-key', async () => {
    const workDir = makeTempDir()
    const projectDir = join(workDir, 'project')
    const sessionDir = join(workDir, 'sessions')
    mkdirSync(projectDir, { recursive: true })

    const seenAuth: Array<string | null> = []
    const seenModels: string[] = []
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        if (request.method !== 'POST') return new Response('not found', { status: 404 })
        seenAuth.push(request.headers.get('authorization'))
        const body = (await request.json()) as { model: string }
        seenModels.push(body.model)
        return sseResponse([
          { choices: [{ delta: { content: 'local ok' } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] }
        ])
      }
    })
    activeServer = server
    const baseUrl = `http://127.0.0.1:${server.port}/v1`

    // .env 里仍有云端 OPENAI_API_KEY，但连本地时指定 --no-api-key 就不应带 Authorization。
    const result = await runCli(
      ['--base-url', baseUrl, '--no-api-key', '--cwd', projectDir, '-p', 'ping'],
      {
        KERN_SESSION_DIR: sessionDir,
        KERN_MODEL: undefined,
        DEFAULT_MODEL: 'qwen/qwen4-35b-a3b',
        OPENAI_API_KEY: 'cloud-secret'
      }
    )

    expect(result.stderr).toBe('')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe('local ok\n')
    expect(seenAuth).toEqual([null])
    expect(seenModels).toEqual(['qwen/qwen4-35b-a3b'])
  })

  test('--local switches to local defaults and forwards reasoning effort', async () => {
    const workDir = makeTempDir()
    const projectDir = join(workDir, 'project')
    const sessionDir = join(workDir, 'sessions')
    mkdirSync(projectDir, { recursive: true })

    const seenAuth: Array<string | null> = []
    const bodies: Array<Record<string, unknown>> = []
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        if (request.method !== 'POST') return new Response('not found', { status: 404 })
        seenAuth.push(request.headers.get('authorization'))
        bodies.push((await request.json()) as Record<string, unknown>)
        return sseResponse([
          { choices: [{ delta: { content: 'local ok' } }] },
          { choices: [{ delta: {}, finish_reason: 'stop' }] }
        ])
      }
    })
    activeServer = server
    const localBaseUrl = `http://127.0.0.1:${server.port}/v1`

    const result = await runCli(
      ['--local', '--reasoning-effort', 'high', '--cwd', projectDir, '-p', 'ping'],
      {
        KERN_SESSION_DIR: sessionDir,
        LOCAL_BASE_URL: localBaseUrl,
        LOCAL_MODEL: 'local/qwen',
        OPENAI_API_KEY: 'cloud-secret',
        KERN_REASONING_EFFORT: 'low'
      }
    )
    expect(result.stderr).toBe('')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe('local ok\n')
    expect(seenAuth).toEqual([null])
    expect(bodies[0]?.model).toBe('local/qwen')
    expect(bodies[0]?.reasoning_effort).toBe('high')

    const envResult = await runCli(['--local', '--cwd', projectDir, '-p', 'ping'], {
      KERN_SESSION_DIR: sessionDir,
      LOCAL_BASE_URL: localBaseUrl,
      LOCAL_MODEL: 'local/qwen',
      OPENAI_API_KEY: 'cloud-secret',
      KERN_REASONING_EFFORT: 'low'
    })
    expect(envResult.exitCode).toBe(0)
    expect(bodies[1]?.reasoning_effort).toBe('low')

    const noEffort = await runCli(['--local', '--cwd', projectDir, '-p', 'ping'], {
      KERN_SESSION_DIR: sessionDir,
      LOCAL_BASE_URL: localBaseUrl,
      LOCAL_MODEL: 'local/qwen',
      OPENAI_API_KEY: 'cloud-secret'
    })
    expect(noEffort.exitCode).toBe(0)
    expect('reasoning_effort' in (bodies[2] ?? {})).toBe(false)
    expect(seenAuth).toEqual([null, null, null])
  })

  test('--choose validates interactive-only usage and TTY requirement', async () => {
    const withPrompt = await runCli(['--choose', '-p', 'hi'])
    expect(withPrompt.exitCode).toBe(1)
    expect(withPrompt.stderr).toContain('--choose 只能用于交互 TUI 模式')

    const withJson = await runCli(['--choose', '--json', 'hi'])
    expect(withJson.exitCode).toBe(1)
    expect(withJson.stderr).toContain('--choose 只能用于交互 TUI 模式')

    const withList = await runCli(['--choose', '--list-models'])
    expect(withList.exitCode).toBe(1)
    expect(withList.stderr).toContain('--choose 只能用于交互 TUI 模式')

    const nonTty = await runCli(['-tui', '--choose'])
    expect(nonTty.exitCode).toBe(1)
    expect(nonTty.stderr).toContain('--choose 需要交互终端（TTY）')
  })

  test('rejects invalid reasoning effort from flag and env', async () => {
    const flagResult = await runCli(['--reasoning-effort', 'turbo', '-p', 'hi'])
    expect(flagResult.exitCode).toBe(1)
    expect(flagResult.stderr).toContain('Invalid --reasoning-effort')

    const envResult = await runCli(['-p', 'hi'], { KERN_REASONING_EFFORT: 'turbo' })
    expect(envResult.exitCode).toBe(1)
    expect(envResult.stderr).toContain('Invalid KERN_REASONING_EFFORT')
  })

  test('--list-models queries the endpoint without creating a session file', async () => {
    const workDir = makeTempDir()
    const sessionDir = join(workDir, 'sessions')
    const seenHeaders: Array<Record<string, string>> = []
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        seenHeaders.push(Object.fromEntries(request.headers.entries()))
        return new Response(
          JSON.stringify({
            object: 'list',
            data: [{ id: 'qwen/qwen4-35b-a3b' }, { id: 'meta/other' }]
          }),
          { headers: { 'Content-Type': 'application/json' } }
        )
      }
    })
    activeServer = server
    const baseUrl = `http://127.0.0.1:${server.port}/v1`

    const result = await runCli(['--list-models', '--base-url', baseUrl, '--no-api-key'], {
      KERN_SESSION_DIR: sessionDir
    })

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe('qwen/qwen4-35b-a3b\nmeta/other\n')
    expect(seenHeaders[0]?.['user-agent']).toMatch(/^kern\//)
    expect(() => readdirSync(sessionDir)).toThrow()
  })

  test('user regression: --json followed by -p still emits JSONL events', async () => {
    const workDir = makeTempDir()
    const projectDir = join(workDir, 'project')
    const sessionDir = join(workDir, 'sessions')
    mkdirSync(projectDir, { recursive: true })

    const baseUrl = startMockServer(() =>
      sseResponse([{ choices: [{ delta: { content: '正常回答' }, finish_reason: 'stop' }] }])
    )

    const result = await runCli(
      [
        '--json',
        '--base-url',
        baseUrl,
        '--api-key',
        'k',
        '--model',
        'm',
        '--cwd',
        projectDir,
        '-p',
        '介绍项目'
      ],
      { KERN_SESSION_DIR: sessionDir }
    )

    expect(result.exitCode).toBe(0)
    const lines = result.stdout.trim().split('\n')
    const first = JSON.parse(lines[0]!) as { type: string }
    const last = JSON.parse(lines.at(-1)!) as { type: string }
    expect(first.type).toBe('agent_start')
    expect(last.type).toBe('agent_end')
  })

  test('rejects nonexistent --cwd up front without creating session files', async () => {
    const workDir = makeTempDir()
    const sessionDir = join(workDir, 'sessions')
    const missingCwd = join(workDir, 'never-created')

    const result = await runCli(['--cwd', missingCwd, '-p', 'hi'], {
      KERN_SESSION_DIR: sessionDir
    })

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('工作目录不存在或不是目录')
    expect(result.stderr).toContain(missingCwd)
    expect(existsSync(sessionDir)).toBe(false)
  })

  test('print mode supports --thinking and --show-tools', async () => {
    const workDir = makeTempDir()
    const projectDir = join(workDir, 'project')
    const sessionDir = join(workDir, 'sessions')
    mkdirSync(projectDir, { recursive: true })

    let calls = 0
    const baseUrl = startMockServer(() => {
      calls += 1
      if (calls === 1) {
        return sseResponse([
          { choices: [{ delta: { reasoning_content: '先想一步' } }] },
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'c1',
                      type: 'function',
                      function: { name: 'bash', arguments: '{"command":"echo hi"}' }
                    }
                  ]
                }
              }
            ]
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
        ])
      }
      return sseResponse([
        { choices: [{ delta: { reasoning_content: '再想一步' } }] },
        { choices: [{ delta: { content: '最终答案' }, finish_reason: 'stop' }] }
      ])
    })

    const result = await runCli(
      [
        '--base-url',
        baseUrl,
        '--api-key',
        'k',
        '--model',
        'm',
        '--cwd',
        projectDir,
        '--thinking',
        '--show-tools',
        '-p',
        'do it'
      ],
      { KERN_SESSION_DIR: sessionDir }
    )

    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('先想一步')
    expect(result.stdout).toContain('再想一步')
    expect(result.stdout).toContain('最终答案')
    expect(result.stdout).toContain('▸ 思考过程')
    expect(result.stderr).toContain('▸ bash')
    expect(result.stderr).toContain('✓ bash')
  })

  test('--max-turns lets N tool rounds run and brakes round N+1 tools before another LLM request', async () => {
    const workDir = makeTempDir()
    const projectDir = join(workDir, 'project')
    const sessionDir = join(workDir, 'sessions')
    mkdirSync(projectDir, { recursive: true })

    let llmCalls = 0
    const baseUrl = startMockServer(() => {
      llmCalls += 1
      return sseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: `call_loop_${llmCalls}`,
                    type: 'function',
                    function: { name: 'bash', arguments: '{"command":"echo again"}' }
                  }
                ]
              }
            }
          ]
        },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
      ])
    })

    const result = await runCli(
      [
        '--max-turns',
        '3',
        '--base-url',
        baseUrl,
        '--api-key',
        'k',
        '--model',
        'm',
        '--cwd',
        projectDir,
        'loop forever'
      ],
      { KERN_SESSION_DIR: sessionDir }
    )

    // 第 1~3 轮工具正常执行，第 4 轮模型又请求工具时被拦截并 terminate，因此第 5 次 LLM 请求不会发生
    expect(llmCalls).toBe(4)
    expect(result.exitCode).toBe(2)
    expect(result.stderr).toContain('--max-turns')
  })

  test('SIGINT gracefully aborts an in-flight model stream and exits with 130', async () => {
    const workDir = makeTempDir()
    const projectDir = join(workDir, 'project')
    const sessionDir = join(workDir, 'sessions')
    mkdirSync(projectDir, { recursive: true })

    const encoder = new TextEncoder()
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        if (request.method !== 'POST') return new Response('not found', { status: 404 })
        // 发一个增量后故意挂住不结束，模拟长生成中的请求
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ choices: [{ delta: { content: '正在写……' } }] })}\n\n`
              )
            )
          }
        })
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
      }
    })
    activeServer = server
    const baseUrl = `http://127.0.0.1:${server.port}/v1`

    const proc = Bun.spawn(
      [
        'bun',
        cliPath,
        '--json',
        '--base-url',
        baseUrl,
        '--api-key',
        'k',
        '--model',
        'm',
        '--cwd',
        projectDir,
        'hi'
      ],
      {
        stdout: 'pipe',
        stderr: 'pipe',
        cwd: projectDir,
        env: {
          ...buildCliEnv(process.env, { KERN_SESSION_DIR: sessionDir }),
          KERN_DISABLE_ENV_FILES: '1'
        }
      }
    )

    try {
      // 事件驱动同步：等子进程 stdout 真正输出第一个流式文本增量后再发 SIGINT，不靠 sleep 猜时序
      const reader = proc.stdout.getReader()
      const decoder = new TextDecoder()
      let received = ''
      const firstDelta = (async () => {
        while (!received.includes('正在写……')) {
          const { value, done } = await reader.read()
          if (done) break
          received += decoder.decode(value, { stream: true })
        }
      })()
      const ready = await Promise.race([
        firstDelta.then(() => true),
        Bun.sleep(8000).then(() => false)
      ])
      reader.releaseLock()
      expect(ready).toBe(true)

      proc.kill('SIGINT')
      const exited = await Promise.race([
        proc.exited,
        Bun.sleep(8000).then(() => 'timeout' as const)
      ])
      expect(exited).toBe(130)

      const stderr = await new Response(proc.stderr).text()
      expect(stderr).toContain('收到 Ctrl+C')
      expect(stderr).not.toContain('posix_spawn')
    } finally {
      proc.kill('SIGKILL')
    }
  })

  test('does not auto-load project extensions unless --trust-project-extensions is passed', async () => {
    const workDir = makeTempDir()
    const projectDir = join(workDir, 'project')
    const sessionDir = join(workDir, 'sessions')
    const extDir = join(projectDir, '.kern', 'extensions')
    mkdirSync(extDir, { recursive: true })

    writeFileSync(
      join(extDir, 'boom.ts'),
      `export default function boom() {
  throw new Error('project extension should not load')
}
`
    )

    const baseUrl = startMockServer(() =>
      sseResponse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }])
    )

    const withoutTrust = await runCli(
      ['--base-url', baseUrl, '--no-api-key', '--model', 'm', '--cwd', projectDir, '-p', 'hi'],
      { KERN_SESSION_DIR: sessionDir }
    )
    expect(withoutTrust.exitCode).toBe(0)
    expect(withoutTrust.stdout).toBe('ok\n')

    const withTrust = await runCli(
      [
        '--trust-project-extensions',
        '--base-url',
        baseUrl,
        '--no-api-key',
        '--model',
        'm',
        '--cwd',
        projectDir,
        '-p',
        'hi'
      ],
      { KERN_SESSION_DIR: sessionDir }
    )
    expect(withTrust.exitCode).toBe(1)
    expect(withTrust.stderr).toContain('project extension should not load')
  })

  test('trusted project extensions run beforeToolCall hook', async () => {
    const workDir = makeTempDir()
    const projectDir = join(workDir, 'project')
    const sessionDir = join(workDir, 'sessions')
    const extDir = join(projectDir, '.kern', 'extensions')
    mkdirSync(extDir, { recursive: true })

    writeFileSync(
      join(extDir, 'guard.ts'),
      `export default function guard(api) {
  api.setStatus('guard', 'guard-on')
  api.onBeforeToolCall((input) => {
    if (input.toolName === 'bash') return { block: true, reason: '扩展禁止执行 bash' }
  })
}
`
    )

    let calls = 0
    const baseUrl = startMockServer(() => {
      calls += 1
      if (calls === 1) {
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'c1',
                      type: 'function',
                      function: { name: 'bash', arguments: '{"command":"echo hi"}' }
                    }
                  ]
                }
              }
            ]
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
        ])
      }
      return sseResponse([
        { choices: [{ delta: { content: '已收到扩展拦截反馈' }, finish_reason: 'stop' }] }
      ])
    })

    const result = await runCli(
      [
        '--interactive',
        '--trust-project-extensions',
        '--base-url',
        baseUrl,
        '--api-key',
        'k',
        '--model',
        'm',
        '--cwd',
        projectDir,
        '-p',
        '执行 bash'
      ],
      { KERN_SESSION_DIR: sessionDir }
    )

    // 非 TTY 下 --interactive 自动回落 print 文本模式，但扩展拦截钩子照常生效
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('已收到扩展拦截反馈')
    expect(calls).toBe(2)

    // 会话记录里应能看到扩展拦截的 reason 被回填给模型
    const encodedDir = readdirSync(sessionDir)[0]!
    const sessDir = join(sessionDir, encodedDir)
    const files = readdirSync(sessDir).filter((f) => f.endsWith('.jsonl'))
    const content = readFileSync(join(sessDir, files[0]!), 'utf8')
    expect(content).toContain('扩展禁止执行 bash')
  })

  test('-v prints kern version', async () => {
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, '../package.json'), 'utf8')) as {
      version: string
    }
    const result = await runCli(['-v'])
    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim()).toBe(`kern ${pkg.version}`)
    expect(result.stderr).toBe('')
  })

  test('auto-detects local LM Studio context and skips probing when overridden', async () => {
    const workDir = makeTempDir()
    const projectDir = join(workDir, 'project')
    const sessionDir = join(workDir, 'sessions')
    mkdirSync(projectDir, { recursive: true })

    const paths: string[] = []
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const url = new URL(request.url)
        paths.push(url.pathname)
        if (url.pathname === '/api/v0/models') {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: 'local-qwen',
                  state: 'loaded',
                  loaded_context_length: 498779,
                  max_context_length: 1048576
                }
              ]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
        if (url.pathname === '/v1/chat/completions') {
          return sseResponse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }])
        }
        return new Response('not found', { status: 404 })
      }
    })
    activeServer = server
    const baseUrl = `http://127.0.0.1:${server.port}/v1`

    const first = await runCli(
      [
        '--base-url',
        baseUrl,
        '--no-api-key',
        '--model',
        'local-qwen',
        '--cwd',
        projectDir,
        '-p',
        'hi'
      ],
      { KERN_SESSION_DIR: sessionDir }
    )
    expect(first.exitCode).toBe(0)
    expect(first.stdout).toBe('ok\n')
    expect(paths).toContain('/api/v0/models')

    paths.length = 0
    const second = await runCli(
      [
        '--base-url',
        baseUrl,
        '--no-api-key',
        '--model',
        'local-qwen',
        '--context-window',
        '1000000',
        '--cwd',
        projectDir,
        '-p',
        'hi'
      ],
      { KERN_SESSION_DIR: sessionDir }
    )
    expect(second.exitCode).toBe(0)
    expect(paths).not.toContain('/api/v0/models')

    paths.length = 0
    const third = await runCli(
      [
        '--base-url',
        baseUrl,
        '--no-api-key',
        '--model',
        'local-qwen',
        '--cwd',
        projectDir,
        '-p',
        'hi'
      ],
      { KERN_SESSION_DIR: sessionDir, KERN_CONTEXT_WINDOW: '200000' }
    )
    expect(third.exitCode).toBe(0)
    expect(paths).not.toContain('/api/v0/models')
  })

  test('shows help and rejects invalid invocations', async () => {
    const help = await runCli(['--help'])
    expect(help.exitCode).toBe(0)
    expect(help.stdout).toContain('Usage:')
    expect(help.stdout).toContain('-tui')
    expect(help.stdout).toContain('--choose')
    expect(help.stdout).toContain('--trust-project-extensions')
    expect(help.stdout).toContain('--continue')
    expect(help.stdout).toContain('-v, --version')

    const colored = await runCli(['-h'], { FORCE_COLOR: '1' })
    expect(colored.stdout).toContain('\x1b[1;36mOptions:\x1b[0m')
    expect(colored.stdout).toContain('\x1b[32m--choose\x1b[0m')

    const noPrompt = await runCli([])
    expect(noPrompt.exitCode).toBe(1)
    expect(noPrompt.stderr).toContain('Usage:')

    const unknown = await runCli(['--bogus'])
    expect(unknown.exitCode).toBe(1)
    expect(unknown.stderr).toContain('Unknown option: --bogus')

    const badMode = await runCli(['--mode', 'xml', 'hi'])
    expect(badMode.exitCode).toBe(1)
    expect(badMode.stderr).toContain('Invalid --mode "xml"')
  })
})

describe('CLI v1 features', () => {
  test('extension hooks: appendSystemPrompt, before block and lifecycle appendEntry', async () => {
    const projectDir = makeTempDir()
    const sessionDir = makeTempDir()
    const extPath = join(projectDir, 'ext.ts')
    writeFileSync(
      extPath,
      `export default function ext(api) {
  api.appendSystemPrompt('EXTRA_PROMPT_MARKER')
  api.on('before_tool_call', (input) => {
    if (input.toolName === 'bash') return { block: true, reason: 'blocked by test ext' }
    return undefined
  })
  api.on('agent_end', () => {
    api.appendEntry('audit', { done: true })
  })
}
`
    )
    let calls = 0
    const requests: MockRequest[] = []
    const baseUrl = startMockServer((request) => {
      requests.push(request)
      calls += 1
      if (calls === 1) {
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_1',
                      type: 'function',
                      function: { name: 'bash', arguments: '{"command":"echo hi"}' }
                    }
                  ]
                }
              }
            ]
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
        ])
      }
      return sseResponse([
        { choices: [{ delta: { content: 'done' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] }
      ])
    })

    const result = await runCli(
      [
        '--json',
        '--cwd',
        projectDir,
        '--extension',
        extPath,
        '--base-url',
        baseUrl,
        '--api-key',
        'k',
        '--model',
        'm',
        '-p',
        'hi'
      ],
      { KERN_SESSION_DIR: sessionDir }
    )
    expect(result.exitCode).toBe(0)
    expect(requests[0]?.body.messages[0]?.content).toContain('EXTRA_PROMPT_MARKER')
    expect(requests[0]?.body.tools?.map((tool) => tool.function.name)).toEqual([
      'read',
      'write',
      'edit',
      'bash',
      'glob',
      'ls',
      'grep',
      'web_fetch',
      'todo_write'
    ])
    const secondRequest = requests[1]
    const toolMessage = secondRequest?.body.messages.find((message) => message.role === 'tool')
    expect(toolMessage?.content).toContain('blocked by test ext')
    const sessionFiles = findSessionFiles(sessionDir)
    expect(sessionFiles.length).toBeGreaterThan(0)
    const contents = sessionFiles.map((file) => readFileSync(file, 'utf8')).join('\n')
    expect(contents).toContain('"customType":"audit"')
  })

  test('skills are indexed in system prompt and /skill: expands into a user message', async () => {
    const projectDir = makeTempDir()
    const sessionDir = makeTempDir()
    mkdirSync(join(projectDir, '.kern/skills/review'), { recursive: true })
    writeFileSync(
      join(projectDir, '.kern/skills/review/SKILL.md'),
      '---\nname: review\ndescription: Review code carefully\n---\n# Review\nCheck tests.'
    )
    const requests: MockRequest[] = []
    const baseUrl = startMockServer((request) => {
      requests.push(request)
      return sseResponse([
        { choices: [{ delta: { content: 'ok' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] }
      ])
    })
    const result = await runCli(
      [
        '-p',
        '/skill:review src/a.ts',
        '--cwd',
        projectDir,
        '--base-url',
        baseUrl,
        '--api-key',
        'k',
        '--model',
        'm'
      ],
      { KERN_SESSION_DIR: sessionDir }
    )
    expect(result.exitCode).toBe(0)
    expect(requests[0]?.body.messages[0]?.content).toContain('Available skills')
    expect(requests[0]?.body.messages[0]?.content).toContain('review: Review code carefully')
    const userMessage = requests[0]?.body.messages.find((message) => message.role === 'user')
    expect(userMessage?.content).toContain('# Review')
    expect(userMessage?.content).toContain('User args: src/a.ts')
  })

  test('todo_write persists custom entry and injects todo prompt on resume', async () => {
    const projectDir = makeTempDir()
    const sessionDir = makeTempDir()
    let calls = 0
    const requests: MockRequest[] = []
    const baseUrl = startMockServer((request) => {
      requests.push(request)
      calls += 1
      if (calls === 1) {
        return sseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_todo',
                      type: 'function',
                      function: {
                        name: 'todo_write',
                        arguments: '{"todos":[{"content":"finish v1.0","status":"pending"}]}'
                      }
                    }
                  ]
                }
              }
            ]
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
        ])
      }
      return sseResponse([
        { choices: [{ delta: { content: 'done' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] }
      ])
    })
    const args = [
      '--json',
      '--cwd',
      projectDir,
      '--base-url',
      baseUrl,
      '--api-key',
      'k',
      '--model',
      'm'
    ]
    const first = await runCli([...args, '-p', 'add todo'], { KERN_SESSION_DIR: sessionDir })
    expect(first.exitCode).toBe(0)
    const secondRequest = requests[1]
    expect(secondRequest?.body.messages.some((message) => message.role === 'tool')).toBe(true)
    calls = 0
    const resumed = await runCli([...args, '--continue', '-p', 'what next?'], {
      KERN_SESSION_DIR: sessionDir
    })
    expect(resumed.exitCode).toBe(0)
    const resumedSystem = requests.at(-1)?.body.messages[0]?.content ?? ''
    expect(resumedSystem).toContain('Current todo list:')
    expect(resumedSystem).toContain('[ ] finish v1.0')
  })
})

test('CLI v1 MCP: loads .kern/mcp.json tools, calls MCP tool and closes servers', async () => {
  const projectDir = makeTempDir()
  const sessionDir = makeTempDir()
  const script = join(projectDir, 'mcp-fixture.ts')
  writeFileSync(
    script,
    `const decoder = new TextDecoder()
let buffer = ''
function send(value) { process.stdout.write(JSON.stringify(value) + '\\n') }
function handle(line) {
  if (line.trim() === '') return
  const message = JSON.parse(line)
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '0.1.0' } } })
  } else if (message.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } })
  } else if (message.method === 'tools/call') {
    send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: String(message.params?.arguments?.text ?? '') }] } })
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
  mkdirSync(join(projectDir, '.kern'), { recursive: true })
  writeFileSync(
    join(projectDir, '.kern/mcp.json'),
    JSON.stringify({
      servers: {
        fixture: { command: process.execPath, args: ['--no-env-file', script] }
      }
    })
  )
  let calls = 0
  const requests: MockRequest[] = []
  const baseUrl = startMockServer((request) => {
    requests.push(request)
    calls += 1
    if (calls === 1) {
      return sseResponse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_mcp',
                    type: 'function',
                    function: { name: 'echo', arguments: '{"text":"mcp-hello"}' }
                  }
                ]
              }
            }
          ]
        },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
      ])
    }
    return sseResponse([
      { choices: [{ delta: { content: 'done' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] }
    ])
  })
  const result = await runCli(
    [
      '--json',
      '--cwd',
      projectDir,
      '--base-url',
      baseUrl,
      '--api-key',
      'k',
      '--model',
      'm',
      '-p',
      'call echo'
    ],
    { KERN_SESSION_DIR: sessionDir }
  )
  expect(result.exitCode).toBe(0)
  expect(requests[0]?.body.tools?.map((tool) => tool.function.name)).toContain('echo')
  const toolMessage = requests[1]?.body.messages.find((message) => message.role === 'tool')
  expect(toolMessage?.content).toContain('mcp-hello')
  expect(result.stderr).not.toContain('加载 MCP server')
})

describe('CLI review fixes', () => {
  test('failed /skill: does not create empty session and --continue skips empty shell', async () => {
    const projectDir = makeTempDir()
    const sessionDir = makeTempDir()
    const baseUrl = startMockServer(() =>
      sseResponse([
        { choices: [{ delta: { content: 'answer' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] }
      ])
    )
    const commonArgs = [
      '--json',
      '--cwd',
      projectDir,
      '--base-url',
      baseUrl,
      '--api-key',
      'k',
      '--model',
      'm'
    ]
    const first = await runCli([...commonArgs, '-p', 'FIRST_SECRET_CONTEXT'], {
      KERN_SESSION_DIR: sessionDir
    })
    expect(first.exitCode).toBe(0)
    const beforeFiles = findSessionFiles(sessionDir)
    expect(beforeFiles).toHaveLength(1)

    const failed = await runCli([...commonArgs, '-p', '/skill:does_not_exist'], {
      KERN_SESSION_DIR: sessionDir
    })
    expect(failed.exitCode).toBe(1)
    expect(findSessionFiles(sessionDir)).toHaveLength(1)

    // 注入一个更新但只有 header 的空壳会话文件，--continue 应跳过它
    const headerLine = readFileSync(beforeFiles[0]!, 'utf8').split('\n')[0]!
    const emptyFile = beforeFiles[0]!.replace(/[^/]+$/, '99999999999999_empty.jsonl')
    writeFileSync(emptyFile, `${headerLine}\n`)
    const future = new Date(Date.now() + 60_000)
    utimesSync(emptyFile, future, future)

    const requests: MockRequest[] = []
    activeServer?.stop(true)
    const resumedBaseUrl = startMockServer((request) => {
      requests.push(request)
      return sseResponse([
        { choices: [{ delta: { content: 'resumed' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] }
      ])
    })
    const resumed = await runCli(
      [
        '--json',
        '--cwd',
        projectDir,
        '--base-url',
        resumedBaseUrl,
        '--api-key',
        'k',
        '--model',
        'm',
        '--continue',
        '-p',
        'CONTINUE_NOW'
      ],
      { KERN_SESSION_DIR: sessionDir }
    )
    expect(resumed.exitCode).toBe(0)
    expect(JSON.stringify(requests[0]?.body.messages)).toContain('FIRST_SECRET_CONTEXT')
  })

  test('non-TTY -i respects --json, thinking flag and max-turns exit code', async () => {
    const projectDir = makeTempDir()
    const sessionDir = makeTempDir()
    let calls = 0
    const baseUrl = startMockServer(() => {
      calls += 1
      return sseResponse([
        {
          choices: [
            {
              delta: {
                content: 'thinking-secret',
                tool_calls: [
                  {
                    index: 0,
                    id: `call_${calls}`,
                    type: 'function',
                    function: { name: 'bash', arguments: '{"command":"true"}' }
                  }
                ]
              }
            }
          ]
        },
        { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
      ])
    })
    const result = await runCli(
      [
        '--json',
        '--interactive',
        '--max-turns',
        '1',
        '--cwd',
        projectDir,
        '--base-url',
        baseUrl,
        '--api-key',
        'k',
        '--model',
        'm',
        '-p',
        'loop'
      ],
      { KERN_SESSION_DIR: sessionDir, KERN_DISABLE_ENV_FILES: '1' }
    )
    expect(result.exitCode).toBe(2)
    const lines = result.stdout.split('\n').filter((line) => line.trim() !== '')
    expect(lines.length).toBeGreaterThan(0)
    // 每一行都应是合法 JSON（stdout 不混入 thinking 文本）
    expect(() => lines.forEach((line) => JSON.parse(line))).not.toThrow()
    expect(result.stdout).not.toContain('▸ 思考过程')
    expect(result.stderr).toContain('--max-turns')
  })

  test('parseArgs supports --no-markdown', () => {
    expect(parseArgs(['--no-markdown']).markdown).toBe(false)
    expect(parseArgs([]).markdown).toBe(true)
  })
})

test('extension factory appendEntry is replayed into final session and session_start appends after it', async () => {
  const projectDir = makeTempDir()
  const sessionDir = makeTempDir()
  const extPath = join(projectDir, 'boot-ext.ts')
  writeFileSync(
    extPath,
    `export default function bootExt(api) {
  api.appendEntry('boot', { phase: 'factory' })
  api.on('session_start', (event) => {
    api.appendEntry('started', { phase: 'session_start', sessionId: event.sessionId })
  })
}
`
  )
  const baseUrl = startMockServer(() =>
    sseResponse([
      { choices: [{ delta: { content: 'ok' } }] },
      { choices: [{ delta: {}, finish_reason: 'stop' }] }
    ])
  )
  const result = await runCli(
    [
      '--json',
      '--cwd',
      projectDir,
      '--extension',
      extPath,
      '--base-url',
      baseUrl,
      '--api-key',
      'k',
      '--model',
      'm',
      '-p',
      'hi'
    ],
    { KERN_SESSION_DIR: sessionDir }
  )
  expect(result.exitCode).toBe(0)
  const sessionFiles = findSessionFiles(sessionDir)
  expect(sessionFiles).toHaveLength(1)
  const content = readFileSync(sessionFiles[0]!, 'utf8')
  const bootIndex = content.indexOf('"customType":"boot"')
  const startedIndex = content.indexOf('"customType":"started"')
  expect(bootIndex).toBeGreaterThan(-1)
  expect(startedIndex).toBeGreaterThan(bootIndex)
})

import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAssistantMessageEventStream, fauxProvider, openaiCompatibleModel } from '@kern/ai'
import type { AssistantMessage, FauxResponse } from '@kern/ai'
import { AgentSession } from '../agent-session.ts'
import { ExtensionRunner } from '../extensions/runner.ts'
import { SessionManager } from '../session-manager.ts'
import { InteractiveController } from './controller.ts'

const dirs: string[] = []

function createHarness(responses: FauxResponse[]) {
  const dir = mkdtempSync(join(tmpdir(), 'kern-ctrl-test-'))
  dirs.push(dir)
  const provider = fauxProvider({ responses })
  const model = openaiCompatibleModel('faux-model', { baseUrl: 'http://localhost/v1' })
  const session = new AgentSession({
    cwd: dir,
    model,
    streamFn: (m, ctx, opts) => provider.stream(m, ctx, opts),
    sessionManager: SessionManager.inMemory(dir)
  })
  return { session, dir }
}

function createPartialErrorHarness(content: string, errorMessage: string) {
  const dir = mkdtempSync(join(tmpdir(), 'kern-ctrl-test-'))
  dirs.push(dir)
  const model = openaiCompatibleModel('faux-model', { baseUrl: 'http://localhost/v1' })
  const streamFn = () => {
    const stream = createAssistantMessageEventStream()
    const output: AssistantMessage = {
      role: 'assistant',
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
      stopReason: 'stop',
      timestamp: Date.now()
    }
    void (async () => {
      stream.push({ type: 'start', partial: output })
      output.content.push({ type: 'text', text: content })
      stream.push({ type: 'text_start', contentIndex: 0, partial: output })
      stream.push({ type: 'text_delta', contentIndex: 0, delta: content, partial: output })
      output.stopReason = 'error'
      output.errorMessage = errorMessage
      stream.push({ type: 'error', reason: 'error', error: output })
    })()
    return stream
  }
  const session = new AgentSession({
    cwd: dir,
    model,
    streamFn,
    sessionManager: SessionManager.inMemory(dir)
  })
  return { session, dir }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('InteractiveController', () => {
  test('submitting prompt produces user and assistant entries and updates footer tokens', async () => {
    const { session } = createHarness([
      {
        content: [
          { type: 'thinking', thinking: '先想' },
          { type: 'text', text: '正式答案' }
        ],
        usage: { input: 123, output: 45, cacheRead: 0, cacheWrite: 0, totalTokens: 168 }
      }
    ])
    const controller = new InteractiveController(session, { cwdLabel: '~/p' })

    await controller.submit('你好')
    const state = controller.getViewState()

    expect(state.isStreaming).toBe(false)
    const userEntry = state.entries.find((e) => e.role === 'user')
    expect(userEntry && userEntry.role === 'user' ? userEntry.text : null).toBe('你好')
    const assistantEntry = state.entries.find((e) => e.role === 'assistant')
    expect(assistantEntry && assistantEntry.role === 'assistant').toBe(true)
    if (assistantEntry && assistantEntry.role === 'assistant') {
      expect(
        assistantEntry.blocks.some((b) => b.kind === 'text' && b.text.includes('正式答案'))
      ).toBe(true)
    }
    expect(state.footer.modelId).toBe('faux-model')
    expect(state.footer.inputTokens).toBe(123)

    controller.dispose()
  })

  test('/new starts a fresh session and clears rendered entries', async () => {
    const { session } = createHarness([
      { content: [{ type: 'text', text: 'first' }] },
      { content: [{ type: 'text', text: 'second' }] }
    ])
    const controller = new InteractiveController(session, { cwdLabel: '~/p' })

    await controller.submit('hello')
    expect(controller.getViewState().entries).toHaveLength(2)

    await controller.submit('/new')
    const afterNew = controller.getViewState()
    expect(afterNew.entries).toEqual([])
    expect(afterNew.overlay?.title).toBe('已开始新会话')
    expect(session.messages).toEqual([])

    await controller.submit('again')
    const afterAgain = controller.getViewState()
    expect(afterAgain.entries).toHaveLength(2)
    expect(session.sessionManager.buildMessages().map((message) => message.role)).toEqual([
      'user',
      'assistant'
    ])
    controller.dispose()
  })

  test('forwards reasoning effort to footer when configured', () => {
    const { session } = createHarness([])
    const controller = new InteractiveController(session, {
      cwdLabel: '~/p',
      reasoningEffort: 'high'
    })
    expect(controller.getViewState().footer.reasoningEffort).toBe('high')
    controller.dispose()

    const { session: plainSession } = createHarness([])
    const plainController = new InteractiveController(plainSession, { cwdLabel: '~/p' })
    expect(plainController.getViewState().footer.reasoningEffort).toBeUndefined()
    plainController.dispose()
  })

  test('model errors surface as overlay and remove empty assistant placeholder', async () => {
    const { session } = createHarness([
      {
        stopReason: 'error',
        errorMessage: 'Unable to connect. Is the computer able to access the url?'
      }
    ])
    const controller = new InteractiveController(session, { cwdLabel: '~/p' })

    await controller.submit('你好')
    const state = controller.getViewState()

    expect(state.isStreaming).toBe(false)
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0]?.role).toBe('user')
    expect(state.overlay?.title).toContain('模型请求失败')
    expect(state.overlay?.title).toContain('faux-model')
    const lines = state.overlay?.lines.join('\n') ?? ''
    expect(lines).toContain('Unable to connect. Is the computer able to access the url?')
    expect(lines).toContain('端点：http://localhost/v1')
    expect(lines).toContain('本地模型服务是否已启动')
    controller.dispose()
  })

  test('model errors after partial output keep streamed text and show error overlay', async () => {
    const { session } = createPartialErrorHarness('已经输出的半截内容', 'connection reset')
    const controller = new InteractiveController(session, { cwdLabel: '~/p' })

    await controller.submit('你好')
    const state = controller.getViewState()

    expect(state.entries).toHaveLength(2)
    const assistantEntry = state.entries.find((e) => e.role === 'assistant')
    expect(assistantEntry && assistantEntry.role === 'assistant').toBe(true)
    if (assistantEntry && assistantEntry.role === 'assistant') {
      expect(
        assistantEntry.blocks.some(
          (b) => b.kind === 'text' && b.text.includes('已经输出的半截内容')
        )
      ).toBe(true)
    }
    expect(state.overlay?.lines.join('\n')).toContain('connection reset')
    controller.dispose()
  })

  test('aborted model response removes empty placeholder without error overlay', async () => {
    const { session } = createHarness([
      { stopReason: 'aborted', errorMessage: 'Request was aborted' }
    ])
    const controller = new InteractiveController(session, { cwdLabel: '~/p' })

    await controller.submit('你好')
    const state = controller.getViewState()

    expect(state.overlay).toBeNull()
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0]?.role).toBe('user')
    controller.dispose()
  })

  test('slash commands /thinking /plugins /tools and Esc overlay abort behavior', async () => {
    const { session } = createHarness([{ content: [{ type: 'text', text: 'ok' }] }])
    const runner = new ExtensionRunner()
    await runner.load([
      {
        name: 'demo-plugin',
        source: '/ext/demo.ts',
        factory(api) {
          api.setStatus('demo', 'demo: on')
        }
      }
    ])
    const controller = new InteractiveController(session, {
      cwdLabel: '~/p',
      extensionRunner: runner
    })

    expect(controller.getViewState().thinkingMode).toBe('auto')
    await controller.submit('/thinking')
    expect(controller.getViewState().thinkingMode).toBe('expand')
    controller.toggleThinking()
    expect(controller.getViewState().thinkingMode).toBe('hide')
    await controller.submit('/thinking')
    expect(controller.getViewState().thinkingMode).toBe('auto')

    await controller.submit('/plugins')
    expect(controller.getViewState().overlay?.title).toContain('已加载扩展')
    expect(controller.getViewState().overlay?.lines.join('\n')).toContain('demo-plugin')

    let abortCalled = 0
    const origAbort = session.abort.bind(session)
    session.abort = () => {
      abortCalled += 1
      origAbort()
    }
    // 弹窗打开时按 Esc 只关弹窗，不中断会话
    controller.abort()
    expect(controller.getViewState().overlay).toBeNull()
    expect(abortCalled).toBe(0)

    // 无弹窗时调用 session.abort
    controller.abort()
    expect(abortCalled).toBe(1)

    await controller.submit('/tools')
    expect(controller.getViewState().overlay?.lines.join('\n')).toContain('bash')
    controller.close()
    expect(controller.getViewState().footer.extensionCount).toBe(1)
  })

  test('submitting while streaming uses steer instead of concurrent prompt', async () => {
    const { session } = createHarness([
      { content: [{ type: 'text', text: '第一轮长回答' }], delayMs: 120 },
      { content: [{ type: 'text', text: '收到插话后的回答' }] }
    ])
    const controller = new InteractiveController(session, { cwdLabel: '~/p' })

    let steerCount = 0
    const origSteer = session.agent.steer.bind(session.agent)
    session.agent.steer = (msg) => {
      steerCount += 1
      origSteer(msg)
    }

    const running = controller.submit('初始任务')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(controller.getViewState().isStreaming).toBe(true)

    // 运行中再提交：走 steer 而不是并发 prompt，submit 立即返回
    await controller.submit('中途补充一句')
    expect(steerCount).toBe(1)

    await running
    await session.waitForIdle()
    expect(controller.getViewState().isStreaming).toBe(false)
    controller.dispose()
  })

  test('/compact /tree /branch /fork commands and /help work end to end', async () => {
    const { session } = createHarness([
      { content: [{ type: 'text', text: 'first answer' }] },
      { content: [{ type: 'text', text: 'SUMMARY-TEXT' }] },
      { content: [{ type: 'text', text: 'follow answer' }] }
    ])
    const controller = new InteractiveController(session, { cwdLabel: '~/p' })
    await controller.submit('hello')
    const firstAssistantId = session.sessionManager.getBranch()[1]!.id

    await controller.submit('/compact')
    let state = controller.getViewState()
    expect(state.overlay?.title).toBe('上下文已压缩')
    expect(state.overlay?.lines.join('\n')).toContain('仅摘要')
    expect(session.sessionManager.getBranch().some((entry) => entry.type === 'compaction')).toBe(
      true
    )
    expect(session.messages).toHaveLength(1)

    await controller.submit('/tree')
    state = controller.getViewState()
    expect(state.overlay?.title).toContain('会话树')
    const treeText = state.overlay?.lines.join('\n') ?? ''
    expect(treeText).toContain(firstAssistantId)
    expect(treeText).toContain('compaction(')
    expect(treeText).toContain('●')

    await controller.submit(`/branch ${firstAssistantId}`)
    state = controller.getViewState()
    expect(state.overlay?.title).toContain(`已切换到分支 ${firstAssistantId}`)
    expect(state.entries).toEqual([])
    expect(session.messages).toHaveLength(2)

    await controller.submit('follow up')
    expect(session.messages).toHaveLength(4)
    expect(JSON.stringify(session.messages.at(-1))).toContain('follow answer')

    const oldManager = session.sessionManager
    await controller.submit('/fork')
    state = controller.getViewState()
    expect(state.overlay?.title).toContain('已 Fork')
    expect(session.sessionManager).not.toBe(oldManager)
    expect(session.sessionManager.header.id).not.toBe(oldManager.header.id)
    expect(session.messages).toHaveLength(4)

    await controller.submit('/help')
    expect(controller.getViewState().overlay?.lines.join('\n')).toContain('/compact')
    await controller.submit('/branch')
    expect(controller.getViewState().overlay?.title).toBe('用法')
    controller.dispose()
  })

  test('/compact shows progress, blocks concurrent input, and Esc aborts it', async () => {
    const { session } = createHarness([
      { content: [{ type: 'text', text: 'first' }] },
      { content: [{ type: 'text', text: 'late summary' }], delayMs: 300 }
    ])
    const controller = new InteractiveController(session, { cwdLabel: '~/p' })
    await controller.submit('hello')

    const running = controller.submit('/compact')
    await Bun.sleep(5)
    expect(controller.getViewState().isStreaming).toBe(true)
    expect(controller.getViewState().streamingLabel).toBe('正在压缩上下文…')
    await controller.submit('blocked during compact')
    expect(controller.getViewState().overlay?.title).toBe('正在压缩上下文')

    controller.abort()
    await running
    const state = controller.getViewState()
    expect(state.isStreaming).toBe(false)
    expect(state.overlay?.title).toBe('已取消压缩')
    expect(session.sessionManager.getBranch().some((entry) => entry.type === 'compaction')).toBe(
      false
    )
    expect(session.messages).toHaveLength(2)
    controller.dispose()
  })

  test('surfaces auto-compaction failures as an overlay after the prompt completes', async () => {
    const { session } = createHarness([
      {
        content: [{ type: 'text', text: 'first' }],
        usage: { input: 900, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 910 }
      },
      { stopReason: 'error', errorMessage: 'auto summary boom' },
      { content: [{ type: 'text', text: 'second' }] }
    ])
    session.agent.state.model = { ...session.agent.state.model, contextWindow: 1000 }
    const controller = new InteractiveController(session, { cwdLabel: '~/p' })
    await controller.submit(`first ${'x'.repeat(700)}`)
    expect(controller.getViewState().overlay).toBeNull()

    await controller.submit('second prompt')
    const state = controller.getViewState()
    expect(state.overlay?.title).toBe('自动压缩失败')
    expect(state.overlay?.lines.join('\n')).toContain('auto summary boom')
    expect(JSON.stringify(state.entries.at(-1))).toContain('second')
    controller.dispose()
  })

  test('/tree command errors are surfaced as overlay instead of rejecting submit', async () => {
    const { session } = createHarness([])
    const controller = new InteractiveController(session, { cwdLabel: '~/p' })
    const original = session.sessionManager.getBranch.bind(session.sessionManager)
    session.sessionManager.getBranch = () => {
      throw new Error('Broken session branch')
    }
    await controller.submit('/tree')
    expect(controller.getViewState().overlay?.title).toBe('命令执行失败')
    expect(controller.getViewState().overlay?.lines.join('\n')).toContain('Broken session branch')
    session.sessionManager.getBranch = original
    controller.dispose()
  })

  test('exit command triggers onExit and closes controller', async () => {
    const { session } = createHarness([])
    let exited = 0
    const controller = new InteractiveController(session, {
      cwdLabel: '~/p',
      onExit: () => {
        exited += 1
      }
    })
    await controller.submit('/exit')
    expect(exited).toBe(1)
  })
})

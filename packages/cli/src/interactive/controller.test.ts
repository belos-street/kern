import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fauxProvider, openaiCompatibleModel } from '@kern/ai'
import type { FauxResponse } from '@kern/ai'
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

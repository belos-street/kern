import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fauxProvider, openaiCompatibleModel } from '@kern/ai'
import { AgentSession } from '../agent-session.ts'
import { SessionManager } from '../session-manager.ts'
import type { SkillInfo } from '../skills.ts'
import { InteractiveController } from './controller.ts'

const dirs: string[] = []

function createHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'kern-ctrl-confirm-'))
  dirs.push(dir)
  const provider = fauxProvider({
    responses: [{ content: [{ type: 'text', text: 'done' }] }]
  })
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

describe('InteractiveController confirm and /skill:', () => {
  test('confirm shows state and resolves true/false; second concurrent confirm returns false', async () => {
    const { session } = createHarness()
    const controller = new InteractiveController(session, { cwdLabel: '~/p' })
    const first = controller.confirm('Allow write?', 'file: src/app.ts')
    expect(controller.getViewState().confirm).toEqual({
      title: 'Allow write?',
      detail: 'file: src/app.ts'
    })
    expect(await controller.confirm('Second?', 'ignored')).toBe(false)
    controller.resolveConfirm(true)
    expect(await first).toBe(true)
    expect(controller.getViewState().confirm).toBeNull()

    const second = controller.confirm('Deny?')
    controller.abort()
    expect(await second).toBe(false)
    expect(controller.getViewState().confirm).toBeNull()
  })

  test('expands /skill: commands through the session prompt', async () => {
    const { session } = createHarness()
    const skills: SkillInfo[] = [
      {
        name: 'review',
        description: 'Review code',
        path: '/skills/review/SKILL.md',
        body: '# Review\nCheck tests.'
      }
    ]
    const controller = new InteractiveController(session, { cwdLabel: '~/p', skills })
    await controller.submit('/skill:review src/a.ts')
    const state = controller.getViewState()
    const userEntry = state.entries.find((entry) => entry.role === 'user')
    expect(userEntry && userEntry.role === 'user' ? userEntry.text : '').toBe(
      '# Review\nCheck tests.\n\nUser args: src/a.ts'
    )
    expect(state.history).toEqual(['/skill:review src/a.ts'])
    const assistantEntry = state.entries.find((entry) => entry.role === 'assistant')
    expect(assistantEntry && assistantEntry.role === 'assistant').toBe(true)
  })

  test('unknown /skill: shows error overlay without prompting', async () => {
    const { session } = createHarness()
    const skills: SkillInfo[] = [
      { name: 'review', description: 'Review', path: '/p', body: 'body' }
    ]
    const controller = new InteractiveController(session, { cwdLabel: '~/p', skills })
    await controller.submit('/skill:missing')
    expect(controller.getViewState().overlay?.title).toBe('技能命令错误')
    expect(controller.getViewState().overlay?.lines[0]).toContain('Unknown skill: missing')
    expect(controller.getViewState().entries).toHaveLength(0)
  })
})

describe('confirm external abort', () => {
  test('session.abort() resolves pending confirm false and unblocks loop', async () => {
    const { session } = createHarness()
    const controller = new InteractiveController(session, { cwdLabel: '~/p' })
    const pending = controller.confirm('Allow?', 'detail')
    expect(controller.getViewState().confirm?.title).toBe('Allow?')
    session.abort()
    expect(await pending).toBe(false)
    expect(controller.getViewState().confirm).toBeNull()
    controller.dispose()
  })
})

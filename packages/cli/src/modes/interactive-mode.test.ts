import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fauxProvider, openaiCompatibleModel } from '@kern/ai'
import type { AppProps, TuiMountHandle } from '@kern/tui'
import { AgentSession } from '../agent-session.ts'
import { SessionManager } from '../session-manager.ts'
import { runInteractiveMode } from './interactive-mode.ts'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function createSession(): AgentSession {
  const dir = mkdtempSync(join(tmpdir(), 'kern-interactive-mode-'))
  dirs.push(dir)
  const provider = fauxProvider({
    responses: [{ content: [{ type: 'text', text: 'done' }] }]
  })
  const model = openaiCompatibleModel('faux-model', { baseUrl: 'http://localhost/v1' })
  return new AgentSession({
    cwd: dir,
    model,
    streamFn: (m, ctx, opts) => provider.stream(m, ctx, opts),
    sessionManager: SessionManager.inMemory(dir)
  })
}

describe('runInteractiveMode lifecycle', () => {
  test('mounts TUI before onControllerReady so session_start confirm can render', async () => {
    const session = createSession()
    const steps: string[] = []
    let confirmRendered = false
    const mountTui = (initialProps: AppProps): TuiMountHandle => {
      steps.push('mount')
      expect(initialProps.confirm).toBeNull()
      return {
        update(nextProps: AppProps) {
          if (nextProps.confirm?.title === 'STARTUP_CONFIRM') {
            confirmRendered = true
            steps.push('render-confirm')
            nextProps.onConfirm?.(true)
          }
        },
        unmount() {
          steps.push('unmount')
        },
        waitUntilExit: async () => {}
      }
    }
    const result = await runInteractiveMode(session, {
      stdinIsTTY: true,
      stdoutIsTTY: true,
      mountTui,
      onControllerReady: async (controller) => {
        steps.push('controller-ready')
        const allowed = await Promise.race([
          controller.confirm('STARTUP_CONFIRM', 'detail'),
          Bun.sleep(500).then(() => 'timeout')
        ])
        steps.push(`confirm:${String(allowed)}`)
        controller.close()
      }
    })
    expect(result.exitCode).toBe(0)
    expect(steps.indexOf('mount')).toBeLessThan(steps.indexOf('controller-ready'))
    expect(confirmRendered).toBe(true)
    expect(steps).toContain('confirm:true')
    expect(steps).toContain('unmount')
    session.dispose()
  })
})

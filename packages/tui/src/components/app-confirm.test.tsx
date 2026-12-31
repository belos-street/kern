import { expect, test } from 'bun:test'
import { render } from 'ink-testing-library'
import { App } from './app.tsx'
import { waitFor } from '../test-utils.ts'
import type { AppProps } from '../types.ts'

const FOOTER = {
  modelId: 'test-model',
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheHitRate: null,
  contextPercent: null,
  contextWindow: 128,
  cwdLabel: '~/demo',
  extensionStatuses: [],
  extensionCount: 0
}

function makeProps(overrides: Partial<AppProps> = {}): AppProps {
  return {
    entries: [],
    thinkingMode: 'auto',
    isStreaming: false,
    overlay: null,
    history: [],
    footer: FOOTER,
    onSubmit: () => {},
    onAbort: () => {},
    onExit: () => {},
    onToggleThinking: () => {},
    ...overrides
  }
}

test('renders confirm overlay and resolves with allow/deny keys', async () => {
  const decisions: boolean[] = []
  let app = render(
    <App
      {...makeProps({
        confirm: { title: '确认写入文件？', detail: 'src/app.ts' },
        onConfirm: (allow) => decisions.push(allow)
      })}
    />
  )
  try {
    const frame = app.lastFrame() ?? ''
    expect(frame).toContain('确认写入文件？')
    expect(frame).toContain('src/app.ts')
    expect(frame).toContain('Enter / Y 允许')
    app.stdin.write('\r')
    await waitFor(() => decisions.length === 1)
    expect(decisions).toEqual([true])
  } finally {
    app.unmount()
  }

  app = render(
    <App
      {...makeProps({
        confirm: { title: '确认执行？' },
        onConfirm: (allow) => decisions.push(allow)
      })}
    />
  )
  try {
    app.stdin.write('n')
    await waitFor(() => decisions.length === 2)
    expect(decisions).toEqual([true, false])
  } finally {
    app.unmount()
  }
})

test('Ctrl+C on confirm invokes onAbort', async () => {
  let aborts = 0
  const app = render(
    <App
      {...makeProps({
        confirm: { title: 'Confirm?' },
        onAbort: () => {
          aborts += 1
        }
      })}
    />
  )
  try {
    app.stdin.write('\u0003')
    await waitFor(() => aborts === 1)
    expect(aborts).toBe(1)
  } finally {
    app.unmount()
  }
})

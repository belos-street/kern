import { expect, test } from 'bun:test'
import { render } from 'ink-testing-library'
import { App } from './app.tsx'
import { waitFor } from '../test-utils.ts'
import type { AppProps } from '../types.ts'

const FOOTER = {
  modelId: 'test-model',
  inputTokens: 1200,
  outputTokens: 30,
  cacheReadTokens: 0,
  cacheHitRate: null,
  contextPercent: 1.2,
  contextWindow: 128,
  cwdLabel: '~/demo',
  extensionStatuses: [],
  extensionCount: 1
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

test('renders user entry, streaming thinking expanded and finished thinking collapsed in auto mode', () => {
  const app = render(
    <App
      {...makeProps({
        entries: [
          { key: 'u1', role: 'user', text: '你好请干活' },
          {
            key: 'a1',
            role: 'assistant',
            blocks: [
              {
                kind: 'thinking',
                key: 'th-0-0',
                contentIndex: 0,
                text: '还在想的草稿',
                status: 'streaming',
                startedAt: 1
              },
              {
                kind: 'thinking',
                key: 'th-0-2',
                contentIndex: 2,
                text: '已经想完的长草稿不应显示',
                status: 'done',
                startedAt: 1,
                durationMs: 2000
              }
            ]
          }
        ],
        isStreaming: true
      })}
    />
  )
  try {
    const frame = app.lastFrame() ?? ''
    expect(frame).toContain('你好请干活')
    expect(frame).toContain('还在想的草稿')
    expect(frame).not.toContain('已经想完的长草稿不应显示')
    expect(frame).toContain('2.0s')
    expect(frame).toContain('正在')
    expect(frame).toContain('test-model')
  } finally {
    app.unmount()
  }
})

test('thinkingMode expand shows done thinking and hide hides all thinking', () => {
  const entry = {
    key: 'a1',
    role: 'assistant' as const,
    blocks: [
      {
        kind: 'thinking' as const,
        key: 'th-0-0',
        contentIndex: 0,
        text: '隐藏或展开我',
        status: 'done' as const,
        startedAt: 1
      }
    ]
  }
  const expandedApp = render(<App {...makeProps({ entries: [entry], thinkingMode: 'expand' })} />)
  try {
    expect(expandedApp.lastFrame()).toContain('隐藏或展开我')
  } finally {
    expandedApp.unmount()
  }
  const hiddenApp = render(<App {...makeProps({ entries: [entry], thinkingMode: 'hide' })} />)
  try {
    expect(hiddenApp.lastFrame()).not.toContain('隐藏或展开我')
  } finally {
    hiddenApp.unmount()
  }
})

test('overlay scrolls with arrow keys and does not recall input history', async () => {
  const lines = Array.from({ length: 30 }, (_, i) => `row-${String(i + 1).padStart(2, '0')}`)
  const app = render(
    <App
      {...makeProps({
        overlay: { title: '长面板', lines },
        history: ['old-history']
      })}
    />
  )
  try {
    let frame = app.lastFrame() ?? ''
    expect(frame).toContain('长面板')
    expect(frame).toContain('row-01')
    expect(frame).toContain('↑↓ 滚动 1-')

    app.stdin.write('\u001b[B')
    await waitFor(() => (app.lastFrame() ?? '').includes('row-02'))
    frame = app.lastFrame() ?? ''
    expect(frame).not.toContain('row-01')
    expect(frame).not.toContain('old-history')
  } finally {
    app.unmount()
  }
})

test('overlay, tool block and Tab / Ctrl+C shortcuts work', async () => {
  let toggled = 0
  let exited = 0
  const app = render(
    <App
      {...makeProps({
        entries: [
          {
            key: 'a1',
            role: 'assistant',
            blocks: [
              {
                kind: 'tool',
                key: 'tool-1',
                toolCallId: '1',
                toolName: 'bash',
                argsPreview: '{"command":"ls"}',
                status: 'done',
                durationMs: 42
              }
            ]
          }
        ],
        overlay: { title: '扩展面板标题', lines: ['第一行扩展信息'] },
        onToggleThinking: () => {
          toggled += 1
        },
        onExit: () => {
          exited += 1
        }
      })}
    />
  )
  try {
    const frame = app.lastFrame() ?? ''
    expect(frame).toContain('扩展面板标题')
    expect(frame).toContain('第一行扩展信息')
    expect(frame).toContain('bash')

    app.stdin.write('\t')
    await waitFor(() => toggled === 1)

    app.stdin.write('\u0003')
    await waitFor(() => exited === 1)
  } finally {
    app.unmount()
  }
})

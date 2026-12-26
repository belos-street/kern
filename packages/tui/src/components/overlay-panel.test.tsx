import { expect, test } from 'bun:test'
import { render } from 'ink-testing-library'
import { OverlayPanel } from './overlay-panel.tsx'
import { waitFor } from '../test-utils.ts'

function makeLines(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `row-${String(index + 1).padStart(2, '0')}`)
}

test('renders all lines without scroll hint when content fits', () => {
  const app = render(
    <OverlayPanel
      overlay={{ title: '面板标题', lines: ['第一行', '第二行'] }}
      maxVisibleLines={5}
    />
  )
  try {
    const frame = app.lastFrame() ?? ''
    expect(frame).toContain('面板标题')
    expect(frame).toContain('第一行')
    expect(frame).toContain('第二行')
    expect(frame).not.toContain('↑↓ 滚动')
  } finally {
    app.unmount()
  }
})

test('renders title only when overlay has no lines', () => {
  const app = render(<OverlayPanel overlay={{ title: '空面板', lines: [] }} maxVisibleLines={5} />)
  try {
    const frame = app.lastFrame() ?? ''
    expect(frame).toContain('空面板')
    expect(frame).not.toContain('↑↓ 滚动')
  } finally {
    app.unmount()
  }
})

test('caps visible lines and scrolls one line with up/down arrows', async () => {
  const app = render(
    <OverlayPanel overlay={{ title: '长面板', lines: makeLines(20) }} maxVisibleLines={5} />
  )
  try {
    let frame = app.lastFrame() ?? ''
    expect(frame).toContain('row-01')
    expect(frame).toContain('row-05')
    expect(frame).not.toContain('row-06')
    expect(frame).toContain('↑↓ 滚动 1-5/20')

    app.stdin.write('\u001b[B')
    await waitFor(() => (app.lastFrame() ?? '').includes('↑↓ 滚动 2-6/20'))
    frame = app.lastFrame() ?? ''
    expect(frame).toContain('row-02')
    expect(frame).toContain('row-06')
    expect(frame).not.toContain('row-01')

    app.stdin.write('\u001b[A')
    await waitFor(() => (app.lastFrame() ?? '').includes('↑↓ 滚动 1-5/20'))
    expect(app.lastFrame() ?? '').toContain('row-01')
  } finally {
    app.unmount()
  }
})

test('clamps scrolling at the bottom of the line list', async () => {
  const app = render(
    <OverlayPanel overlay={{ title: '短面板', lines: makeLines(8) }} maxVisibleLines={5} />
  )
  try {
    for (let i = 0; i < 10; i++) {
      app.stdin.write('\u001b[B')
      await new Promise((resolve) => setTimeout(resolve, 2))
    }
    await waitFor(() => (app.lastFrame() ?? '').includes('↑↓ 滚动 4-8/8'))
    const frame = app.lastFrame() ?? ''
    expect(frame).toContain('row-04')
    expect(frame).toContain('row-08')
    expect(frame).not.toContain('row-03')
  } finally {
    app.unmount()
  }
})

test('truncates long overlay lines to keep one visual row per line', () => {
  const longLine = 'x'.repeat(120)
  const app = render(
    <OverlayPanel overlay={{ title: '长行面板', lines: [longLine, '短行'] }} maxVisibleLines={5} />
  )
  try {
    const frame = app.lastFrame() ?? ''
    const lines = frame.split('\n').filter((line) => line.length > 0)
    expect(lines).toHaveLength(5)
    expect(frame).toContain('…')
    expect(frame).not.toContain('x'.repeat(97))
  } finally {
    app.unmount()
  }
})

test('truncates long overlay title to keep the panel within width', () => {
  const app = render(
    <OverlayPanel overlay={{ title: '标'.repeat(120), lines: ['内容'] }} maxVisibleLines={5} />
  )
  try {
    const frame = app.lastFrame() ?? ''
    const lines = frame.split('\n').filter((line) => line.length > 0)
    expect(lines).toHaveLength(4)
    expect(frame).toContain('…')
    expect(frame).not.toContain('标'.repeat(48))
  } finally {
    app.unmount()
  }
})

test('resets scroll offset when overlay changes', async () => {
  const app = render(
    <OverlayPanel overlay={{ title: '面板 A', lines: makeLines(20) }} maxVisibleLines={5} />
  )
  try {
    app.stdin.write('\u001b[B')
    await waitFor(() => (app.lastFrame() ?? '').includes('↑↓ 滚动 2-6/20'))
    app.rerender(
      <OverlayPanel overlay={{ title: '面板 B', lines: makeLines(20) }} maxVisibleLines={5} />
    )
    await waitFor(() => (app.lastFrame() ?? '').includes('↑↓ 滚动 1-5/20'))
    const frame = app.lastFrame() ?? ''
    expect(frame).toContain('面板 B')
    expect(frame).toContain('row-01')
  } finally {
    app.unmount()
  }
})

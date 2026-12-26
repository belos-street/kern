import { expect, test } from 'bun:test'
import { render } from 'ink-testing-library'
import { EditorInput } from './editor-input.tsx'
import { FOCUS_ANIMATION_INTERVAL_MS } from '../state/editor-focus-animation.ts'
import { settle, waitFor } from '../test-utils.ts'

test('typing text and pressing enter submits trimmed value and clears input', async () => {
  const submitted: string[] = []
  const app = render(<EditorInput onSubmit={(t) => submitted.push(t)} />)
  try {
    app.stdin.write('abc')
    await waitFor(() => (app.lastFrame() ?? '').includes('abc'))
    app.stdin.write('\r')
    await waitFor(() => submitted.length === 1)
    expect(submitted).toEqual(['abc'])
    await waitFor(() => !(app.lastFrame() ?? '').includes('abc'))
  } finally {
    app.unmount()
  }
})

test('pasted text and enter in one chunk submits immediately without stale value', async () => {
  const submitted: string[] = []
  const app = render(<EditorInput onSubmit={(t) => submitted.push(t)} />)
  try {
    app.stdin.write('/plugins\r')
    await waitFor(() => submitted.length === 1)
    expect(submitted).toEqual(['/plugins'])
  } finally {
    app.unmount()
  }
})

test('empty or whitespace-only enter does not submit', async () => {
  const submitted: string[] = []
  const app = render(<EditorInput onSubmit={(t) => submitted.push(t)} />)
  try {
    app.stdin.write('\r')
    await settle()
    app.stdin.write('   ')
    await waitFor(() => !(app.lastFrame() ?? '').includes('输入消息'))
    app.stdin.write('\r')
    await settle()
    expect(submitted).toEqual([])
  } finally {
    app.unmount()
  }
})

test('backspace removes last character before submitting', async () => {
  const submitted: string[] = []
  const app = render(<EditorInput onSubmit={(t) => submitted.push(t)} />)
  try {
    app.stdin.write('ab')
    await waitFor(() => (app.lastFrame() ?? '').includes('ab'))
    app.stdin.write('x')
    await waitFor(() => (app.lastFrame() ?? '').includes('abx'))
    app.stdin.write('\u007f')
    await waitFor(() => {
      const frame = app.lastFrame() ?? ''
      return frame.includes('ab') && !frame.includes('abx')
    })
    app.stdin.write('c')
    await waitFor(() => (app.lastFrame() ?? '').includes('abc'))
    app.stdin.write('\r')
    await waitFor(() => submitted.length === 1)
    expect(submitted).toEqual(['abc'])
  } finally {
    app.unmount()
  }
})

test('up arrow recalls history item for editing and submission', async () => {
  const submitted: string[] = []
  const app = render(
    <EditorInput history={['first', 'second']} onSubmit={(t) => submitted.push(t)} />
  )
  try {
    app.stdin.write('\u001b[A')
    await waitFor(() => (app.lastFrame() ?? '').includes('second'))
    app.stdin.write('\r')
    await waitFor(() => submitted.length === 1)
    expect(submitted).toEqual(['second'])
  } finally {
    app.unmount()
  }
})

test('long input keeps a single-line tail window and submits the full value', async () => {
  const submitted: string[] = []
  const app = render(<EditorInput onSubmit={(t) => submitted.push(t)} />)
  try {
    const longValue = 'a'.repeat(120)
    app.stdin.write(longValue)
    await waitFor(() => (app.lastFrame() ?? '').includes('…'))
    const frame = app.lastFrame() ?? ''
    const lines = frame.split('\n').filter((line) => line.length > 0)
    expect(lines).toHaveLength(3)
    expect(frame).toContain(`…${'a'.repeat(93)}`)
    expect(frame).not.toContain('a'.repeat(94))
    app.stdin.write('\r')
    await waitFor(() => submitted.length === 1)
    expect(submitted).toEqual([longValue])
  } finally {
    app.unmount()
  }
})

test('long Chinese input keeps wide characters intact inside the viewport', async () => {
  const submitted: string[] = []
  const app = render(<EditorInput onSubmit={(t) => submitted.push(t)} />)
  try {
    const longValue = '你'.repeat(50)
    app.stdin.write(longValue)
    await waitFor(() => (app.lastFrame() ?? '').includes('…'))
    const frame = app.lastFrame() ?? ''
    const lines = frame.split('\n').filter((line) => line.length > 0)
    expect(lines).toHaveLength(3)
    expect(frame).toContain(`…${'你'.repeat(46)}`)
    expect(frame).not.toContain('你'.repeat(47))
    app.stdin.write('\r')
    await waitFor(() => submitted.length === 1)
    expect(submitted).toEqual([longValue])
  } finally {
    app.unmount()
  }
})

test('typed text survives focus animation ticks and still submits', async () => {
  const submitted: string[] = []
  const app = render(<EditorInput onSubmit={(t) => submitted.push(t)} />)
  try {
    app.stdin.write('ab')
    await waitFor(() => (app.lastFrame() ?? '').includes('ab'))
    await new Promise((resolve) => setTimeout(resolve, FOCUS_ANIMATION_INTERVAL_MS * 2 + 50))
    expect(app.lastFrame() ?? '').toContain('ab')
    app.stdin.write('c\r')
    await waitFor(() => submitted.length === 1)
    expect(submitted).toEqual(['abc'])
  } finally {
    app.unmount()
  }
})

test('disabled input ignores typing and enter', async () => {
  const submitted: string[] = []
  const app = render(<EditorInput disabled onSubmit={(t) => submitted.push(t)} />)
  try {
    app.stdin.write('xyz')
    await settle()
    app.stdin.write('\r')
    await settle()
    expect(submitted).toEqual([])
    expect(app.lastFrame() ?? '').not.toContain('xyz')
  } finally {
    app.unmount()
  }
})

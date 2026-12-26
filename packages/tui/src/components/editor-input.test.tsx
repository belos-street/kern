import { expect, test } from 'bun:test'
import { render } from 'ink-testing-library'
import { EditorInput } from './editor-input.tsx'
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

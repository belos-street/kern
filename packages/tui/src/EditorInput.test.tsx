import { expect, test } from 'bun:test'
import { render } from 'ink-testing-library'
import { EditorInput } from './EditorInput.tsx'

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20))
}

test('typing text and pressing enter submits trimmed value and clears input', async () => {
  const submitted: string[] = []
  const app = render(<EditorInput onSubmit={(t) => submitted.push(t)} />)
  try {
    app.stdin.write('abc')
    await tick()
    expect(app.lastFrame()).toContain('abc')
    app.stdin.write('\r')
    await tick()
    expect(submitted).toEqual(['abc'])
    expect(app.lastFrame()).not.toContain('abc')
  } finally {
    app.unmount()
  }
})

test('pasted text and enter in one chunk submits immediately without stale value', async () => {
  const submitted: string[] = []
  const app = render(<EditorInput onSubmit={(t) => submitted.push(t)} />)
  try {
    app.stdin.write('/plugins\r')
    await tick()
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
    await tick()
    app.stdin.write('   ')
    await tick()
    app.stdin.write('\r')
    await tick()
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
    await tick()
    app.stdin.write('x')
    await tick()
    app.stdin.write('\u007f')
    await tick()
    app.stdin.write('c')
    await tick()
    app.stdin.write('\r')
    await tick()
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
    await tick()
    expect(app.lastFrame()).toContain('second')
    app.stdin.write('\r')
    await tick()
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
    await tick()
    app.stdin.write('\r')
    await tick()
    expect(submitted).toEqual([])
    expect(app.lastFrame()).not.toContain('xyz')
  } finally {
    app.unmount()
  }
})

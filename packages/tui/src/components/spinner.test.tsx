import { expect, test } from 'bun:test'
import { render } from 'ink-testing-library'
import { Spinner, SPINNER_FRAMES } from './spinner.tsx'
import { waitFor } from '../test-utils.ts'

const FRAMES = ['1', '2', '3', '4', '5', '6']

test('Spinner renders the label and cycles frames over time', async () => {
  const app = render(<Spinner label="正在思考…" frames={FRAMES} intervalMs={5} />)
  try {
    expect(app.lastFrame()).toContain('正在思考…')
    const seen = new Set<string>()
    const deadline = Date.now() + 1000
    while (Date.now() < deadline && seen.size < 2) {
      const frame = app.lastFrame() ?? ''
      const matched = FRAMES.find((f) => frame.startsWith(`${f} `))
      if (matched) seen.add(matched)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(seen.size).toBeGreaterThan(1)
  } finally {
    app.unmount()
  }
})

test('Spinner without a label renders just the frame', () => {
  const app = render(<Spinner frames={['*']} intervalMs={1000} />)
  try {
    expect((app.lastFrame() ?? '').trim()).toBe('*')
  } finally {
    app.unmount()
  }
})

test('Spinner reflects updated frames prop', async () => {
  const app = render(<Spinner frames={['A']} intervalMs={1000} />)
  try {
    expect(app.lastFrame()).toBe('A')
    app.rerender(<Spinner frames={['B']} intervalMs={1000} />)
    await waitFor(() => app.lastFrame() === 'B')
  } finally {
    app.unmount()
  }
})

test('Spinner starts cycling after intervalMs changes from a long interval', async () => {
  const app = render(<Spinner frames={['1', '2', '3']} intervalMs={1000} />)
  try {
    expect(app.lastFrame()).toBe('1')
    app.rerender(<Spinner frames={['1', '2', '3']} intervalMs={5} />)
    const seen = new Set<string>()
    const deadline = Date.now() + 500
    while (Date.now() < deadline && seen.size < 2) {
      const frame = (app.lastFrame() ?? '').trim()
      if (frame) seen.add(frame)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    expect(seen.size).toBeGreaterThan(1)
  } finally {
    app.unmount()
  }
})

test('SPINNER_FRAMES exposes a multi-frame braille animation', () => {
  expect(SPINNER_FRAMES.length).toBeGreaterThan(1)
})

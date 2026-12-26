import { expect, test } from 'bun:test'
import { render } from 'ink-testing-library'
import { Spinner, SPINNER_FRAMES } from './spinner.tsx'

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

test('SPINNER_FRAMES exposes a multi-frame braille animation', () => {
  expect(SPINNER_FRAMES.length).toBeGreaterThan(1)
})

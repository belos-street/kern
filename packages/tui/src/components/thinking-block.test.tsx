import { expect, test } from 'bun:test'
import { render } from 'ink-testing-library'
import { ThinkingBlock } from './thinking-block.tsx'

test('expanded thinking renders full text inside dim border', () => {
  const app = render(<ThinkingBlock text="先比较两种方案再决定" status="streaming" expanded />)
  try {
    expect(app.lastFrame()).toContain('先比较两种方案再决定')
  } finally {
    app.unmount()
  }
})

test('collapsed thinking with duration renders seconds and char count summary', () => {
  const app = render(<ThinkingBlock text="abc" status="done" durationMs={3200} expanded={false} />)
  try {
    const frame = app.lastFrame() ?? ''
    expect(frame).toContain('3.2s')
    expect(frame).toContain('3 字')
    expect(frame).not.toContain('abc')
  } finally {
    app.unmount()
  }
})

test('collapsed thinking without duration omits seconds', () => {
  const app = render(<ThinkingBlock text="abcd" status="done" expanded={false} />)
  try {
    const frame = app.lastFrame() ?? ''
    expect(frame).toContain('4 字')
    expect(frame).not.toMatch(/\d+\.\d+s/)
  } finally {
    app.unmount()
  }
})

test('empty streaming thinking text shows placeholder without crashing', () => {
  const app = render(<ThinkingBlock text="" status="streaming" expanded />)
  try {
    expect(app.lastFrame()).toBeTruthy()
  } finally {
    app.unmount()
  }
})

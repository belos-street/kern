import { expect, test } from 'bun:test'
import { render } from 'ink-testing-library'
import { StatusFooter } from './status-footer.tsx'

const BASE = {
  modelId: 'qwen/qwen4-35b-a3b',
  inputTokens: 2100,
  outputTokens: 340,
  cacheReadTokens: 0,
  cacheHitRate: null,
  contextPercent: 2.5,
  contextWindow: 128,
  cwdLabel: '~/project',
  extensionStatuses: [],
  extensionCount: 0
}

test('null cache hit rate renders CH— instead of 0%', () => {
  const app = render(<StatusFooter {...BASE} />)
  try {
    const frame = app.lastFrame() ?? ''
    expect(frame).toContain('CH—')
    expect(frame).not.toContain('CH0')
    expect(frame).toContain('qwen/qwen4-35b-a3b')
    expect(frame).toContain('~/project')
    expect(frame).toContain('扩展 0 个')
    expect(frame).not.toContain('思考')
    const firstLine = frame.split('\n')[0] ?? ''
    expect(firstLine).toMatch(/128k\s{2,}qwen\/qwen4-35b-a3b/)
  } finally {
    app.unmount()
  }
})

test('numeric cache hit rate and extension statuses render on both rows', () => {
  const app = render(
    <StatusFooter
      {...BASE}
      cacheReadTokens={800}
      cacheHitRate={65}
      gitBranch="main"
      extensionCount={2}
      extensionStatuses={[{ key: 'mcp', text: 'mcp: 3 servers' }]}
    />
  )
  try {
    const frame = app.lastFrame() ?? ''
    expect(frame).toContain('CH65.0%')
    expect(frame).toContain('R800')
    expect(frame).toContain('~/project (main)')
    expect(frame).toContain('扩展 2 个')
    expect(frame).toContain('mcp: 3 servers')
  } finally {
    app.unmount()
  }
})

test('renders reasoning effort on second row only when provided', () => {
  const app = render(<StatusFooter {...BASE} reasoningEffort="high" gitBranch="main" />)
  try {
    const frame = app.lastFrame() ?? ''
    expect(frame).toContain('~/project (main) · 思考 high · 扩展 0 个')
  } finally {
    app.unmount()
  }
})

test('high context usage still renders context segment', () => {
  const app = render(<StatusFooter {...BASE} contextPercent={95} contextWindow={200} />)
  try {
    expect(app.lastFrame()).toContain('95.0%/200k')
  } finally {
    app.unmount()
  }
})

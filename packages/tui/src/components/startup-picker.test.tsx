import { expect, test } from 'bun:test'
import { render } from 'ink-testing-library'
import { StartupPicker, type StartupPickerResult } from './startup-picker.tsx'
import { waitFor } from '../test-utils.ts'

const MODELS = [
  { id: 'default', label: 'deepseek-flash', detail: 'https://api.deepseek.com · ctx 1049k' },
  { id: 'local', label: 'qwen/qwen4-35b-a3b', detail: 'http://127.0.0.1:1234/v1 · ctx 499k' }
]

test('renders radio options with initial selection and model focus', () => {
  const app = render(
    <StartupPicker
      models={MODELS}
      initialModelId="default"
      onConfirm={() => {}}
      onCancel={() => {}}
    />
  )
  try {
    const frame = app.lastFrame() ?? ''
    expect(frame).toContain('Kern 启动配置')
    expect(frame).toContain('▸ 模型')
    expect(frame).toContain('思考档位')
    expect(frame).toContain('◉ deepseek-flash')
    expect(frame).toContain('○ qwen/qwen4-35b-a3b')
    expect(frame).toContain('https://api.deepseek.com · ctx 1049k')
    expect(frame).toContain('http://127.0.0.1:1234/v1 · ctx 499k')
    expect(frame).toContain('◉ 默认（不发送 reasoning_effort）')
    expect(frame).toContain('○ off（关闭模型思考）')
    expect(frame).toContain('○ low')
    expect(frame).toContain('○ medium')
    expect(frame).toContain('○ high')
    expect(frame).toContain('○ xhigh')
    expect(frame).toContain('↑↓ 选择 · Tab 切换分组 · Enter 开始 · Esc 退出')
  } finally {
    app.unmount()
  }
})

test('moves model selection with up/down wrapping and confirms selected model', async () => {
  const results: StartupPickerResult[] = []
  const app = render(
    <StartupPicker
      models={MODELS}
      initialModelId="default"
      onConfirm={(result) => results.push(result)}
      onCancel={() => {}}
    />
  )
  try {
    app.stdin.write('\u001b[B')
    await waitFor(() => (app.lastFrame() ?? '').includes('◉ qwen/qwen4-35b-a3b'))
    expect(app.lastFrame() ?? '').toContain('○ deepseek-flash')

    app.stdin.write('\u001b[B')
    await waitFor(() => (app.lastFrame() ?? '').includes('◉ deepseek-flash'))

    app.stdin.write('\u001b[A')
    await waitFor(() => (app.lastFrame() ?? '').includes('◉ qwen/qwen4-35b-a3b'))

    app.stdin.write('\r')
    await waitFor(() => results.length === 1)
    expect(results).toEqual([{ modelId: 'local' }])
    expect('reasoningEffort' in (results[0] ?? {})).toBe(false)
  } finally {
    app.unmount()
  }
})

test('switches focus to effort group and returns selected reasoning effort', async () => {
  const results: StartupPickerResult[] = []
  const app = render(
    <StartupPicker
      models={MODELS}
      initialModelId="local"
      initialReasoningEffort="low"
      onConfirm={(result) => results.push(result)}
      onCancel={() => {}}
    />
  )
  try {
    let frame = app.lastFrame() ?? ''
    expect(frame).toContain('◉ qwen/qwen4-35b-a3b')
    expect(frame).toContain('◉ low')
    expect(frame).toContain('▸ 模型')

    app.stdin.write('\t')
    await waitFor(() => (app.lastFrame() ?? '').includes('▸ 思考档位'))
    frame = app.lastFrame() ?? ''
    expect(frame).toContain('▸ 思考档位')
    expect(frame).not.toContain('▸ 模型')

    app.stdin.write('\u001b[A')
    await waitFor(() => (app.lastFrame() ?? '').includes('◉ off（关闭模型思考）'))

    app.stdin.write('\r')
    await waitFor(() => results.length === 1)
    expect(results).toEqual([{ modelId: 'local', reasoningEffort: 'off' }])
  } finally {
    app.unmount()
  }
})

test('left/right arrows switch focus and default effort omits reasoningEffort', async () => {
  const results: StartupPickerResult[] = []
  const app = render(
    <StartupPicker
      models={MODELS}
      initialModelId="default"
      onConfirm={(result) => results.push(result)}
      onCancel={() => {}}
    />
  )
  try {
    app.stdin.write('\u001b[C')
    await waitFor(() => (app.lastFrame() ?? '').includes('▸ 思考档位'))
    app.stdin.write('\u001b[D')
    await waitFor(() => (app.lastFrame() ?? '').includes('▸ 模型'))

    app.stdin.write('\r')
    await waitFor(() => results.length === 1)
    expect(results[0]).toEqual({ modelId: 'default' })
    expect('reasoningEffort' in (results[0] ?? {})).toBe(false)
  } finally {
    app.unmount()
  }
})

test('cancels on escape and ctrl+c without confirming', async () => {
  let cancels = 0
  let confirms = 0
  const app = render(
    <StartupPicker
      models={MODELS}
      initialModelId="default"
      onConfirm={() => {
        confirms += 1
      }}
      onCancel={() => {
        cancels += 1
      }}
    />
  )
  try {
    app.stdin.write('\u001b')
    await waitFor(() => cancels === 1)
    app.stdin.write('\u0003')
    await waitFor(() => cancels === 2)
    expect(confirms).toBe(0)
  } finally {
    app.unmount()
  }
})

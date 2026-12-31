import { expect, test } from 'bun:test'
import { render } from 'ink-testing-library'
import { MarkdownText } from './markdown-text.tsx'

test('renders headings, bold, inline code, lists and fenced code blocks', () => {
  const app = render(
    <MarkdownText
      text={
        '# Title\n\nHello **bold** and `code`\n\n- item one\n1. item two\n\n```ts\nconst x = 1\n```'
      }
    />
  )
  try {
    const frame = app.lastFrame() ?? ''
    expect(frame).toContain('Title')
    expect(frame).not.toContain('# Title')
    expect(frame).toContain('Hello')
    expect(frame).toContain('bold')
    expect(frame).toContain('code')
    expect(frame).toContain('item one')
    expect(frame).toContain('1. item two')
    expect(frame).toContain('const x = 1')
    expect(frame).not.toContain('**')
    expect(frame).not.toContain('```')
  } finally {
    app.unmount()
  }
})

test('falls back to raw text for empty parsed input', () => {
  const app = render(<MarkdownText text="" />)
  try {
    expect(app.lastFrame() ?? '').toBe('')
  } finally {
    app.unmount()
  }
})

import { ChatView } from './chat-view.tsx'

test('ChatView can disable markdown rendering', () => {
  const app = render(
    <ChatView
      markdown={false}
      thinkingMode="auto"
      entries={[
        {
          key: 'a1',
          role: 'assistant',
          blocks: [{ kind: 'text', key: 't1', contentIndex: 0, text: '**bold**' }]
        }
      ]}
    />
  )
  try {
    const frame = app.lastFrame() ?? ''
    expect(frame).toContain('**bold**')
  } finally {
    app.unmount()
  }
})

import { describe, expect, test } from 'bun:test'
import { parseInline, parseMarkdown } from './markdown.ts'

describe('parseInline', () => {
  test('returns plain text and empty input safely', () => {
    expect(parseInline('hello world')).toEqual([{ text: 'hello world' }])
    expect(parseInline('')).toEqual([])
  })

  test('parses bold, italic and inline code spans', () => {
    expect(parseInline('Hello **world** and *now* `code`.')).toEqual([
      { text: 'Hello ' },
      { text: 'world', bold: true },
      { text: ' and ' },
      { text: 'now', italic: true },
      { text: ' ' },
      { text: 'code', code: true },
      { text: '.' }
    ])
  })

  test('keeps unmatched markers literal and preserves newlines', () => {
    expect(parseInline('**not bold')).toEqual([{ text: '**not bold' }])
    expect(parseInline('line1\nline2')).toEqual([{ text: 'line1\nline2' }])
    expect(parseInline('a `unclosed')).toEqual([{ text: 'a `unclosed' }])
  })

  test('merges adjacent spans with identical styles', () => {
    expect(parseInline('**a****b**')).toEqual([{ text: 'ab', bold: true }])
  })
})

describe('parseMarkdown', () => {
  test('returns empty array for empty or whitespace input', () => {
    expect(parseMarkdown('')).toEqual([])
    expect(parseMarkdown('  \n\n  ')).toEqual([])
  })

  test('parses headings, paragraphs and inline markup', () => {
    expect(parseMarkdown('# Title\n\n## Sub\nHello **world**')).toEqual([
      { type: 'heading', level: 1, spans: [{ text: 'Title' }] },
      { type: 'heading', level: 2, spans: [{ text: 'Sub' }] },
      {
        type: 'paragraph',
        spans: [{ text: 'Hello ' }, { text: 'world', bold: true }]
      }
    ])
  })

  test('joins consecutive lines into one paragraph', () => {
    expect(parseMarkdown('line1\nline2\n\nline3')).toEqual([
      { type: 'paragraph', spans: [{ text: 'line1\nline2' }] },
      { type: 'paragraph', spans: [{ text: 'line3' }] }
    ])
  })

  test('parses fenced code blocks and keeps unclosed block until end', () => {
    expect(parseMarkdown('```ts\nconst x = 1\nconsole.log(x)\n```\nafter')).toEqual([
      { type: 'code', language: 'ts', text: 'const x = 1\nconsole.log(x)' },
      { type: 'paragraph', spans: [{ text: 'after' }] }
    ])
    expect(parseMarkdown('```\nraw\n**not bold**')).toEqual([
      { type: 'code', text: 'raw\n**not bold**' }
    ])
  })

  test('parses unordered and ordered list items', () => {
    expect(parseMarkdown('- one\n* **two**\n1. first\n2. second')).toEqual([
      { type: 'list-item', ordered: false, marker: '•', spans: [{ text: 'one' }] },
      {
        type: 'list-item',
        ordered: false,
        marker: '•',
        spans: [{ text: 'two', bold: true }]
      },
      { type: 'list-item', ordered: true, marker: '1.', spans: [{ text: 'first' }] },
      { type: 'list-item', ordered: true, marker: '2.', spans: [{ text: 'second' }] }
    ])
  })

  test('normalizes CRLF input', () => {
    expect(parseMarkdown('# Title\r\n\r\nbody')).toEqual([
      { type: 'heading', level: 1, spans: [{ text: 'Title' }] },
      { type: 'paragraph', spans: [{ text: 'body' }] }
    ])
  })
})

describe('markdown review fixes', () => {
  test('handles code spans containing asterisks and nested bold/italic', () => {
    expect(parseInline('*it with `a*b` code*')).toEqual([
      { text: 'it with ', italic: true },
      { text: 'a*b', italic: true, code: true },
      { text: ' code', italic: true }
    ])
    expect(parseInline('**bold with *it* inside**')).toEqual([
      { text: 'bold with ', bold: true },
      { text: 'it', bold: true, italic: true },
      { text: ' inside', bold: true }
    ])
    expect(parseInline('***both***')).toEqual([{ text: 'both', bold: true, italic: true }])
  })

  test('fence closing line must be only backticks and whitespace', () => {
    expect(parseMarkdown('```\nline1\n```说明文字\nline2\n```')).toEqual([
      { type: 'code', text: 'line1\n```说明文字\nline2' }
    ])
    expect(parseMarkdown('````js\nbad')).toEqual([
      { type: 'paragraph', spans: [{ text: '````js\nbad' }] }
    ])
  })
})

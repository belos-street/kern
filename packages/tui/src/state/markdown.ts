/** 极简 Markdown 解析：纯函数（无依赖、无副作用），便于单测与 TUI 渲染复用。 */

export interface MarkdownSpan {
  text: string
  bold?: boolean
  italic?: boolean
  code?: boolean
}

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3; spans: MarkdownSpan[] }
  | { type: 'paragraph'; spans: MarkdownSpan[] }
  | { type: 'list-item'; ordered: boolean; marker: string; spans: MarkdownSpan[] }
  | { type: 'code'; language?: string; text: string }

const UNORDERED_MARKER = '•'

interface InlineStyle {
  bold?: boolean
  italic?: boolean
  code?: boolean
}

function sameStyle(left: MarkdownSpan, right: InlineStyle): boolean {
  return (
    Boolean(left.bold) === Boolean(right.bold) &&
    Boolean(left.italic) === Boolean(right.italic) &&
    Boolean(left.code) === Boolean(right.code)
  )
}

function pushSpan(spans: MarkdownSpan[], text: string, style: InlineStyle = {}): void {
  if (text === '') return
  const last = spans[spans.length - 1]
  if (last && sameStyle(last, style)) {
    last.text += text
    return
  }
  spans.push({
    text,
    ...(style.bold ? { bold: true } : {}),
    ...(style.italic ? { italic: true } : {}),
    ...(style.code ? { code: true } : {})
  })
}

function findClosingCode(text: string, start: number): number {
  return text.indexOf('`', start)
}

function findClosingDelimiter(text: string, start: number, delimiter: string): number {
  let index = start
  while (index < text.length) {
    if (text[index] === '`') {
      const codeEnd = findClosingCode(text, index + 1)
      if (codeEnd !== -1) {
        index = codeEnd + 1
        continue
      }
    }
    if (text.startsWith(delimiter, index)) return index
    index += 1
  }
  return -1
}

function parseSegment(text: string, style: InlineStyle, spans: MarkdownSpan[]): void {
  let index = 0
  let plain = ''
  const flush = (): void => {
    if (plain !== '') {
      pushSpan(spans, plain, style)
      plain = ''
    }
  }
  while (index < text.length) {
    const char = text[index]
    if (char === '`') {
      const end = findClosingCode(text, index + 1)
      if (end > index + 1) {
        flush()
        pushSpan(spans, text.slice(index + 1, end), { ...style, code: true })
        index = end + 1
        continue
      }
      plain += char
      index += 1
      continue
    }
    if (text.startsWith('***', index)) {
      const end = findClosingDelimiter(text, index + 3, '***')
      if (end > index + 3) {
        flush()
        parseSegment(text.slice(index + 3, end), { ...style, bold: true, italic: true }, spans)
        index = end + 3
        continue
      }
    }
    if (text.startsWith('**', index)) {
      const end = findClosingDelimiter(text, index + 2, '**')
      if (end > index + 2) {
        flush()
        parseSegment(text.slice(index + 2, end), { ...style, bold: true }, spans)
        index = end + 2
        continue
      }
      plain += '**'
      index += 2
      continue
    }
    if (char === '*') {
      const end = findClosingDelimiter(text, index + 1, '*')
      if (end > index + 1) {
        flush()
        parseSegment(text.slice(index + 1, end), { ...style, italic: true }, spans)
        index = end + 1
        continue
      }
      plain += char
      index += 1
      continue
    }
    plain += char
    index += 1
  }
  flush()
}

/** 解析行内标记：`**粗体**`、`*斜体*`、`` `代码` ``；代码块内的标记不参与解析。 */
export function parseInline(text: string): MarkdownSpan[] {
  const spans: MarkdownSpan[] = []
  parseSegment(text, {}, spans)
  return spans
}

function matchFenceOpen(line: string): { language: string } | undefined {
  const match = /^```([^\s`]*)\s*$/.exec(line.trimStart())
  if (!match) return undefined
  return { language: match[1] ?? '' }
}

function isFenceClose(line: string): boolean {
  return /^```\s*$/.test(line.trimStart())
}

function matchHeading(line: string): { level: 1 | 2 | 3; text: string } | undefined {
  const matched = /^(#{1,3})\s+(.*)$/.exec(line.trimStart())
  if (!matched) return undefined
  const hashes = matched[1] ?? ''
  return { level: hashes.length as 1 | 2 | 3, text: (matched[2] ?? '').trim() }
}

function matchUnordered(line: string): string | undefined {
  const matched = /^[-*]\s+(.*)$/.exec(line.trimStart())
  if (!matched) return undefined
  return (matched[1] ?? '').trim()
}

function matchOrdered(line: string): { marker: string; text: string } | undefined {
  const matched = /^(\d+)\.\s+(.*)$/.exec(line.trimStart())
  if (!matched) return undefined
  return { marker: `${matched[1] ?? ''}.`, text: (matched[2] ?? '').trim() }
}

function startsBlock(line: string): boolean {
  return (
    matchFenceOpen(line) !== undefined ||
    matchHeading(line) !== undefined ||
    matchUnordered(line) !== undefined ||
    matchOrdered(line) !== undefined
  )
}

/** 解析整个 Markdown 文本为 block 列表；空行只做分隔，不产生空 block。 */
export function parseMarkdown(input: string): MarkdownBlock[] {
  const lines = input.replace(/\r\n?/g, '\n').split('\n')
  const blocks: MarkdownBlock[] = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line.trim() === '') {
      index += 1
      continue
    }

    const fence = matchFenceOpen(line)
    if (fence) {
      const body: string[] = []
      index += 1
      while (index < lines.length) {
        const current = lines[index] ?? ''
        if (isFenceClose(current)) {
          index += 1
          break
        }
        body.push(current)
        index += 1
      }
      const text = body.join('\n')
      blocks.push(
        fence.language === ''
          ? { type: 'code', text }
          : { type: 'code', language: fence.language, text }
      )
      continue
    }

    const heading = matchHeading(line)
    if (heading) {
      blocks.push({ type: 'heading', level: heading.level, spans: parseInline(heading.text) })
      index += 1
      continue
    }

    const unordered = matchUnordered(line)
    if (unordered !== undefined) {
      blocks.push({
        type: 'list-item',
        ordered: false,
        marker: UNORDERED_MARKER,
        spans: parseInline(unordered)
      })
      index += 1
      continue
    }

    const ordered = matchOrdered(line)
    if (ordered) {
      blocks.push({
        type: 'list-item',
        ordered: true,
        marker: ordered.marker,
        spans: parseInline(ordered.text)
      })
      index += 1
      continue
    }

    const paragraph: string[] = []
    while (index < lines.length) {
      const current = lines[index] ?? ''
      if (current.trim() === '' || startsBlock(current)) break
      paragraph.push(current.trimEnd())
      index += 1
    }
    blocks.push({ type: 'paragraph', spans: parseInline(paragraph.join('\n')) })
  }

  return blocks
}

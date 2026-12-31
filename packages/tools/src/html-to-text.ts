const BLOCK_TAG_NAMES = [
  'address',
  'article',
  'aside',
  'blockquote',
  'dd',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul'
]

const BLOCK_TAG_PATTERN = new RegExp(`</?(?:${BLOCK_TAG_NAMES.join('|')})\\b[^>]*>`, 'gi')

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: ' ',
  quot: '"'
}

function decodeEntity(match: string, body: string): string {
  if (body.startsWith('#')) {
    const isHex = body[1] === 'x' || body[1] === 'X'
    const digits = isHex ? body.slice(2) : body.slice(1)
    if (digits.length === 0) return match
    const codePoint = Number.parseInt(digits, isHex ? 16 : 10)
    const valid =
      Number.isFinite(codePoint) &&
      codePoint > 0 &&
      codePoint <= 0x10ffff &&
      !(codePoint >= 0xd800 && codePoint <= 0xdfff)
    return valid ? String.fromCodePoint(codePoint) : match
  }
  const decoded = NAMED_ENTITIES[body.toLowerCase()]
  return decoded === undefined ? match : decoded
}

function decodeEntities(text: string): string {
  return text.replace(
    /&(#[xX]?[0-9a-zA-Z]+|[a-zA-Z][0-9a-zA-Z]*);/g,
    (match: string, body: string) => decodeEntity(match, body)
  )
}

function collapseWhitespace(text: string): string {
  const lines: string[] = []
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/[ \t\f\v\r\u00a0]+/g, ' ').trim()
    if (line.length > 0) lines.push(line)
  }
  return lines.join('\n')
}

/**
 * Convert an HTML string into readable plain text.
 *
 * Removes comments, `<script>` / `<style>` blocks and tags, turns block
 * boundaries and `<br>` into line breaks, decodes common entities and
 * collapses whitespace so that lines are trimmed and empty lines dropped.
 */
export function htmlToText(html: string): string {
  if (html.length === 0) return ''

  const stripped = html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '')
    .replace(/<![a-zA-Z][^>]*>/g, '')
    .replace(/<\?[^>]*>/g, '')
    .replace(/<br\b[^>]*>/gi, '\n')
    .replace(BLOCK_TAG_PATTERN, '\n')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')

  return collapseWhitespace(decodeEntities(stripped))
}

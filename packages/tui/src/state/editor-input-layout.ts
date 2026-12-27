export interface EditorInputViewport {
  text: string
  isTruncated: boolean
}

/**
 * 把输入值适配到单行视口：宽度足够时原样返回；超宽时保留「… + 尾部连续后缀」，
 * 且从不切开宽字符（后缀宽度必须整字符整字符地累加，放不下就停）。
 */
export function fitEditorInputValue(value: string, maxWidth: number): EditorInputViewport {
  if (value === '') return { text: '', isTruncated: false }
  if (Bun.stringWidth(value) <= maxWidth) return { text: value, isTruncated: false }
  if (maxWidth <= 0) return { text: '', isTruncated: true }

  const budget = maxWidth - 1 // 固定 1 个 '…' 的前缀预算
  const chars = Array.from(value)
  let used = 0
  let start = chars.length
  while (start > 0) {
    const ch = chars[start - 1]
    const width = Bun.stringWidth(ch ?? '')
    if (used + width > budget) break
    used += width
    start -= 1
  }
  return { text: '…' + chars.slice(start).join(''), isTruncated: true }
}

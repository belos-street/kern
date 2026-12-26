/** overlay 滚动条计算：纯函数，便于单测。 */

export const OVERLAY_MAX_VISIBLE_LINES = 12

/** 除正文外始终保留的行数（边距/边框/标题/提示 + 输入框 + 状态栏，共 11 行）。 */
export const OVERLAY_RESERVED_ROWS = 11

/** 根据终端高度计算 overlay 最多可展示多少行正文，至少 1 行。 */
export function computeOverlayMaxVisibleLines(terminalRows: number): number {
  return Math.max(
    1,
    Math.min(OVERLAY_MAX_VISIBLE_LINES, Math.floor(terminalRows) - OVERLAY_RESERVED_ROWS)
  )
}

/** 把 offset 夹在 [0, lineCount - visibleLines] 区间内；非正的 visibleLines 视为 1。 */
export function clampOverlayOffset(
  offset: number,
  lineCount: number,
  maxVisibleLines: number
): number {
  const visible = Math.max(1, maxVisibleLines)
  const maxOffset = Math.max(0, lineCount - visible)
  return Math.min(Math.max(0, offset), maxOffset)
}

/** 按终端宽度截断单行文本，放不下时以省略号结尾且不拆宽字符。 */
export function truncateOverlayLine(line: string, maxWidth: number): string {
  if (Bun.stringWidth(line) <= maxWidth) {
    return line
  }
  if (maxWidth <= 0) {
    return ''
  }
  let used = 0
  let result = ''
  for (const char of Array.from(line)) {
    const charWidth = Bun.stringWidth(char)
    if (used + charWidth > maxWidth - 1) {
      break
    }
    used += charWidth
    result += char
  }
  return result + '…'
}

/** 每帧时长：约 5fps，避免高频重绘引起闪烁。 */
export const FOCUS_ANIMATION_INTERVAL_MS = 200

/** 呼吸边框色板：中间调青蓝色阶，在亮色与暗色终端背景上都保持可见对比度。 */
export const FOCUS_BORDER_COLORS = [
  '#0e7490',
  '#0c85a1',
  '#0a95b2',
  '#08a6c3',
  '#06b6d4',
  '#08a6c3',
  '#0a95b2',
  '#0c85a1'
] as const

/** 按帧号取边框颜色，超出调色板长度后循环回起点。 */
export function resolveFocusBorderColor(frame: number): string {
  const index = frame % FOCUS_BORDER_COLORS.length
  return FOCUS_BORDER_COLORS[index] ?? FOCUS_BORDER_COLORS[0]
}

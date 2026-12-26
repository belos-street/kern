import { expect, test } from 'bun:test'
import {
  FOCUS_ANIMATION_INTERVAL_MS,
  FOCUS_BORDER_COLORS,
  resolveFocusBorderColor
} from './editor-focus-animation.ts'

test('resolveFocusBorderColor cycles through the breathing palette and wraps around', () => {
  const cycle = FOCUS_BORDER_COLORS.map((_, index) => resolveFocusBorderColor(index))
  expect(new Set(cycle).size).toBeGreaterThanOrEqual(4)
  expect(resolveFocusBorderColor(FOCUS_BORDER_COLORS.length)).toBe(cycle[0] ?? '')
  expect(resolveFocusBorderColor(FOCUS_BORDER_COLORS.length + 2)).toBe(cycle[2] ?? '')
})

test('breathing rhythm stays slow enough to avoid flicker', () => {
  const cycleMs = FOCUS_ANIMATION_INTERVAL_MS * FOCUS_BORDER_COLORS.length
  expect(cycleMs).toBeGreaterThanOrEqual(1200)
  expect(cycleMs).toBeLessThanOrEqual(2000)
})

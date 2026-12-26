import { describe, expect, test } from 'bun:test'
import {
  OVERLAY_MAX_VISIBLE_LINES,
  OVERLAY_RESERVED_ROWS,
  clampOverlayOffset,
  computeOverlayMaxVisibleLines,
  truncateOverlayLine
} from './overlay-scroll.ts'

describe('computeOverlayMaxVisibleLines', () => {
  test('caps visible lines at the maximum for tall terminals', () => {
    expect(OVERLAY_MAX_VISIBLE_LINES).toBe(12)
    expect(OVERLAY_RESERVED_ROWS).toBe(11)
    expect(computeOverlayMaxVisibleLines(30)).toBe(12)
    expect(computeOverlayMaxVisibleLines(24)).toBe(12)
    expect(computeOverlayMaxVisibleLines(23)).toBe(12)
  })

  test('shrinks with terminal rows and never returns less than 1', () => {
    expect(computeOverlayMaxVisibleLines(22)).toBe(11)
    expect(computeOverlayMaxVisibleLines(16)).toBe(5)
    expect(computeOverlayMaxVisibleLines(12)).toBe(1)
    expect(computeOverlayMaxVisibleLines(11)).toBe(1)
    expect(computeOverlayMaxVisibleLines(10)).toBe(1)
    expect(computeOverlayMaxVisibleLines(0)).toBe(1)
    expect(computeOverlayMaxVisibleLines(15.9)).toBe(4)
  })
})

describe('clampOverlayOffset', () => {
  test('returns 0 when all lines fit or line list is empty', () => {
    expect(clampOverlayOffset(3, 5, 10)).toBe(0)
    expect(clampOverlayOffset(4, 0, 5)).toBe(0)
  })

  test('clamps offset between 0 and lineCount - visible lines', () => {
    expect(clampOverlayOffset(-2, 20, 5)).toBe(0)
    expect(clampOverlayOffset(0, 20, 5)).toBe(0)
    expect(clampOverlayOffset(2, 20, 5)).toBe(2)
    expect(clampOverlayOffset(15, 20, 5)).toBe(15)
    expect(clampOverlayOffset(99, 20, 5)).toBe(15)
  })

  test('treats non-positive visible lines as one line', () => {
    expect(clampOverlayOffset(5, 3, 0)).toBe(2)
    expect(clampOverlayOffset(5, 3, -4)).toBe(2)
  })
})

describe('truncateOverlayLine', () => {
  test('keeps lines that fit unchanged', () => {
    expect(truncateOverlayLine('abcdef', 6)).toBe('abcdef')
    expect(truncateOverlayLine('abcdef', 10)).toBe('abcdef')
    expect(truncateOverlayLine('', 5)).toBe('')
  })

  test('truncates from the tail with ellipsis', () => {
    expect(truncateOverlayLine('abcdef', 5)).toBe('abcd…')
    expect(truncateOverlayLine('abcdef', 1)).toBe('…')
    expect(truncateOverlayLine('abcdef', 0)).toBe('')
    expect(truncateOverlayLine('abcdef', -2)).toBe('')
  })

  test('never splits wide characters at the width boundary', () => {
    expect(truncateOverlayLine('你好世界', 8)).toBe('你好世界')
    expect(truncateOverlayLine('你好世界', 5)).toBe('你好…')
    expect(truncateOverlayLine('你好世界', 4)).toBe('你…')
    expect(truncateOverlayLine('ab你好', 4)).toBe('ab…')
  })
})

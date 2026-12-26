import { describe, expect, test } from 'bun:test'
import { fitEditorInputValue } from './editor-input-layout.ts'

describe('fitEditorInputValue', () => {
  test('returns empty viewport for empty value regardless of width', () => {
    expect(fitEditorInputValue('', 10)).toEqual({ text: '', isTruncated: false })
    expect(fitEditorInputValue('', 0)).toEqual({ text: '', isTruncated: false })
    expect(fitEditorInputValue('', -2)).toEqual({ text: '', isTruncated: false })
  })

  test('keeps value unchanged when it fits exactly or with spare width', () => {
    expect(fitEditorInputValue('abcdef', 6)).toEqual({ text: 'abcdef', isTruncated: false })
    expect(fitEditorInputValue('abcdef', 10)).toEqual({ text: 'abcdef', isTruncated: false })
  })

  test('truncates from the front and keeps a single-line tail with ellipsis', () => {
    expect(fitEditorInputValue('abcdef', 5)).toEqual({ text: '…cdef', isTruncated: true })
    expect(fitEditorInputValue('abcdef', 4)).toEqual({ text: '…def', isTruncated: true })
    expect(fitEditorInputValue('abcdef', 1)).toEqual({ text: '…', isTruncated: true })
    expect(fitEditorInputValue('abcdef', 0)).toEqual({ text: '', isTruncated: true })
    expect(fitEditorInputValue('abcdef', -3)).toEqual({ text: '', isTruncated: true })
  })

  test('never splits wide characters at the viewport boundary', () => {
    expect(fitEditorInputValue('你好世界', 8)).toEqual({ text: '你好世界', isTruncated: false })
    expect(fitEditorInputValue('你好世界', 5)).toEqual({ text: '…世界', isTruncated: true })
    expect(fitEditorInputValue('你好世界', 4)).toEqual({ text: '…界', isTruncated: true })
    expect(fitEditorInputValue('你好世界', 2)).toEqual({ text: '…', isTruncated: true })
    expect(fitEditorInputValue('ab你好', 5)).toEqual({ text: '…你好', isTruncated: true })
    expect(fitEditorInputValue('ab你好', 4)).toEqual({ text: '…好', isTruncated: true })
  })
})

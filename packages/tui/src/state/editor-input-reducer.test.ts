import { describe, expect, test } from 'bun:test'
import {
  INITIAL_EDITOR_STATE,
  reduceEditorKey,
  type EditorInputState,
  type EditorKey
} from './editor-input-reducer.ts'

const NO_KEY: EditorKey = {}

function state(value: string, historyIndex = -1): EditorInputState {
  return { value, historyIndex }
}

describe('reduceEditorKey', () => {
  test('enter trims and submits non-empty input, then resets state', () => {
    const result = reduceEditorKey(state('  hello  '), '', { return: true })
    expect(result.submit).toBe('hello')
    expect(result.state).toBe(INITIAL_EDITOR_STATE)
  })

  test('enter on empty or whitespace-only input does not submit', () => {
    const empty = reduceEditorKey(INITIAL_EDITOR_STATE, '', { return: true })
    expect(empty.submit).toBeUndefined()
    expect(empty.state).toBe(INITIAL_EDITOR_STATE)

    const spaces = state('   ')
    const whitespace = reduceEditorKey(spaces, '', { return: true })
    expect(whitespace.submit).toBeUndefined()
    expect(whitespace.state).toBe(spaces)
  })

  test('backspace and delete remove the last character', () => {
    const back = reduceEditorKey(state('abc'), '', { backspace: true })
    expect(back.state).toEqual(state('ab'))
    expect(back.submit).toBeUndefined()

    const del = reduceEditorKey(state('abc'), '', { delete: true })
    expect(del.state).toEqual(state('ab'))
  })

  test('up and down arrows navigate history and clamp at both ends', () => {
    const history = ['first', 'second']
    const up1 = reduceEditorKey(INITIAL_EDITOR_STATE, '', { upArrow: true }, history)
    expect(up1.state).toEqual(state('second', 1))
    const up2 = reduceEditorKey(up1.state, '', { upArrow: true }, history)
    expect(up2.state).toEqual(state('first', 0))
    const up3 = reduceEditorKey(up2.state, '', { upArrow: true }, history)
    expect(up3.state).toEqual(state('first', 0))

    const down1 = reduceEditorKey(up3.state, '', { downArrow: true }, history)
    expect(down1.state).toEqual(state('second', 1))
    const down2 = reduceEditorKey(down1.state, '', { downArrow: true }, history)
    expect(down2.state).toEqual(INITIAL_EDITOR_STATE)
  })

  test('arrow keys with empty or missing history are no-ops returning same state', () => {
    const current = state('draft')
    const up = reduceEditorKey(current, '', { upArrow: true }, [])
    expect(up.state).toBe(current)
    const down = reduceEditorKey(current, '', { downArrow: true })
    expect(down.state).toBe(current)
  })

  test('pasted text with newline submits first segment and keeps the remainder', () => {
    const result = reduceEditorKey(state('prefix '), '/plugins\nextra', NO_KEY)
    expect(result.submit).toBe('prefix /plugins')
    expect(result.state).toEqual(state('extra'))
  })

  test('modifier and special keys return same state reference', () => {
    const current = state('abc')
    for (const key of [
      { escape: true },
      { leftArrow: true },
      { rightArrow: true },
      { tab: true },
      { ctrl: true },
      { meta: true }
    ] satisfies EditorKey[]) {
      const result = reduceEditorKey(current, 'x', key)
      expect(result.state).toBe(current)
      expect(result.submit).toBeUndefined()
    }
  })

  test('ordinary characters append to current value', () => {
    const result = reduceEditorKey(state('ab'), 'cd', NO_KEY)
    expect(result.state).toEqual(state('abcd'))
    expect(result.submit).toBeUndefined()
  })
})

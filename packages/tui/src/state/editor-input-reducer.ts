export interface EditorInputState {
  value: string
  historyIndex: number
}

export interface EditorKey {
  return?: boolean
  backspace?: boolean
  delete?: boolean
  upArrow?: boolean
  downArrow?: boolean
  escape?: boolean
  leftArrow?: boolean
  rightArrow?: boolean
  tab?: boolean
  ctrl?: boolean
  meta?: boolean
}

export interface EditorKeyResult {
  state: EditorInputState
  submit?: string
}

export const INITIAL_EDITOR_STATE: EditorInputState = { value: '', historyIndex: -1 }

/** 把一次按键归约为新状态与可选的提交文本；未变化时返回原 state 引用。 */
export function reduceEditorKey(
  state: EditorInputState,
  input: string,
  key: EditorKey,
  history?: string[]
): EditorKeyResult {
  if (key.return) {
    const text = state.value.trim()
    if (text === '') return { state }
    return { state: INITIAL_EDITOR_STATE, submit: text }
  }

  if (key.backspace || key.delete) {
    return { state: { ...state, value: state.value.slice(0, -1) } }
  }

  if (key.upArrow) {
    if (!history || history.length === 0) return { state }
    const nextIdx =
      state.historyIndex === -1 ? history.length - 1 : Math.max(0, state.historyIndex - 1)
    return { state: { value: history[nextIdx] ?? '', historyIndex: nextIdx } }
  }

  if (key.downArrow) {
    if (state.historyIndex === -1 || !history) return { state }
    if (state.historyIndex + 1 >= history.length) {
      return { state: { value: '', historyIndex: -1 } }
    }
    const nextIdx = state.historyIndex + 1
    return { state: { value: history[nextIdx] ?? '', historyIndex: nextIdx } }
  }

  if (key.escape || key.leftArrow || key.rightArrow || key.tab || key.ctrl || key.meta) {
    return { state }
  }

  if (input === '') return { state }

  // Ink 会把同一批到达的「多字符 + 换行」合并成单个 input（key.return=false），
  // 例如粘贴 "/plugins\r"。这里按换行拆分：首段接上当前缓冲触发提交，剩余部分作为新输入。
  if (input.includes('\r') || input.includes('\n')) {
    const segments = input.split(/\r\n|\r|\n/)
    const candidate = (state.value + (segments[0] ?? '')).trim()
    const nextState: EditorInputState = {
      value: segments.slice(1).join(''),
      historyIndex: -1
    }
    return candidate ? { state: nextState, submit: candidate } : { state: nextState }
  }

  return { state: { ...state, value: state.value + input } }
}

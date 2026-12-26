import { useRef, useState } from 'react'
import { Box, Text, useAnimation, useBoxMetrics, useCursor, useInput, type DOMElement } from 'ink'
import {
  FOCUS_ANIMATION_INTERVAL_MS,
  resolveFocusBorderColor
} from '../state/editor-focus-animation.ts'
import {
  INITIAL_EDITOR_STATE,
  reduceEditorKey,
  type EditorInputState
} from '../state/editor-input-reducer.ts'
import { fitEditorInputValue } from '../state/editor-input-layout.ts'

export interface EditorInputProps {
  disabled?: boolean
  history?: string[]
  placeholder?: string
  onSubmit: (text: string) => void
}

const DEFAULT_PLACEHOLDER = '输入消息，回车发送（运行中回车插话，Esc 中断）'
const INPUT_PREFIX = '❯ '
const BORDER_WIDTH = 1
const PADDING_X = 1

export function EditorInput(props: EditorInputProps) {
  const [state, setState] = useState<EditorInputState>(INITIAL_EDITOR_STATE)
  // 用 ref 同步镜像最新输入：同一 tick 内连续到达多个按键或粘贴「文字+\r」时，
  // 回车回调读到的永远是最新缓冲，不会读到上一次渲染的旧闭包 value。
  const stateRef = useRef<EditorInputState>(INITIAL_EDITOR_STATE)
  const boxRef = useRef<DOMElement | null>(null)
  const { hasMeasured, top, left, clientWidth } = useBoxMetrics(boxRef)
  const { setCursorPosition } = useCursor()
  const disabled = props.disabled === true
  const placeholder = props.placeholder ?? DEFAULT_PLACEHOLDER
  const { frame } = useAnimation({
    interval: FOCUS_ANIMATION_INTERVAL_MS,
    isActive: !disabled
  })
  const borderColor = disabled ? 'gray' : resolveFocusBorderColor(frame)

  const prefixWidth = Bun.stringWidth(INPUT_PREFIX)
  const availableWidth = Math.max(0, clientWidth - PADDING_X * 2 - prefixWidth)
  const viewport = fitEditorInputValue(state.value, availableWidth)

  const cursorX = left + BORDER_WIDTH + PADDING_X + prefixWidth + Bun.stringWidth(viewport.text)
  const cursorY = top + BORDER_WIDTH
  setCursorPosition(disabled || !hasMeasured ? undefined : { x: cursorX, y: cursorY })

  const commitState = (next: EditorInputState): void => {
    stateRef.current = next
    setState(next)
  }

  useInput(
    (input, key) => {
      const result = reduceEditorKey(stateRef.current, input, key, props.history)
      if (result.submit !== undefined) props.onSubmit(result.submit)
      if (result.state !== stateRef.current) commitState(result.state)
    },
    { isActive: !disabled }
  )

  return (
    <Box ref={boxRef} borderStyle="round" borderColor={borderColor} paddingX={PADDING_X}>
      <Text color={disabled ? 'gray' : 'green'}>{INPUT_PREFIX}</Text>
      {state.value === '' && placeholder ? (
        <Text dimColor>{placeholder}</Text>
      ) : (
        <Text>{viewport.text}</Text>
      )}
    </Box>
  )
}

import { useRef, useState } from 'react'
import { Box, Text, useInput } from 'ink'
import {
  INITIAL_EDITOR_STATE,
  reduceEditorKey,
  type EditorInputState
} from '../state/editor-input-reducer.ts'

export interface EditorInputProps {
  disabled?: boolean
  history?: string[]
  placeholder?: string
  onSubmit: (text: string) => void
}

const DEFAULT_PLACEHOLDER = '输入消息，回车发送（运行中回车插话，Esc 中断）'

export function EditorInput(props: EditorInputProps) {
  const [state, setState] = useState<EditorInputState>(INITIAL_EDITOR_STATE)
  // 用 ref 同步镜像最新输入：同一 tick 内连续到达多个按键或粘贴「文字+\r」时，
  // 回车回调读到的永远是最新缓冲，不会读到上一次渲染的旧闭包 value。
  const stateRef = useRef<EditorInputState>(INITIAL_EDITOR_STATE)
  const disabled = props.disabled === true
  const placeholder = props.placeholder ?? DEFAULT_PLACEHOLDER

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
    <Box borderStyle="round" borderColor={disabled ? 'gray' : 'cyan'} paddingX={1}>
      <Text color={disabled ? 'gray' : 'green'}>{'❯ '}</Text>
      {state.value === '' && placeholder ? (
        <Text dimColor>{placeholder}</Text>
      ) : (
        <Text>{state.value}</Text>
      )}
    </Box>
  )
}

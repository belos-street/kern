import { Box, Text, useInput } from 'ink'
import { useState } from 'react'

export interface EditorInputProps {
  disabled?: boolean
  history?: string[]
  placeholder?: string
  onSubmit: (text: string) => void
}

const DEFAULT_PLACEHOLDER = '输入消息，回车发送（运行中回车插话，Esc 中断）'

export function EditorInput(props: EditorInputProps) {
  const [value, setValue] = useState('')
  const [historyIndex, setHistoryIndex] = useState(-1)
  const disabled = props.disabled === true
  const placeholder = props.placeholder ?? DEFAULT_PLACEHOLDER

  useInput(
    (input, key) => {
      if (key.return) {
        const text = value.trim()
        if (text === '') {
          return
        }
        props.onSubmit(text)
        setValue('')
        setHistoryIndex(-1)
        return
      }

      if (key.backspace || key.delete) {
        setValue((prev) => prev.slice(0, -1))
        return
      }

      if (key.upArrow) {
        if (props.history && props.history.length > 0) {
          const nextIdx =
            historyIndex === -1 ? props.history.length - 1 : Math.max(0, historyIndex - 1)
          setHistoryIndex(nextIdx)
          setValue(props.history[nextIdx] ?? '')
        }
        return
      }

      if (key.downArrow) {
        if (historyIndex !== -1 && props.history) {
          if (historyIndex + 1 >= props.history.length) {
            setHistoryIndex(-1)
            setValue('')
          } else {
            setHistoryIndex(historyIndex + 1)
            setValue(props.history[historyIndex + 1] ?? '')
          }
        }
        return
      }

      if (key.escape || key.leftArrow || key.rightArrow || key.tab || key.ctrl || key.meta) {
        return
      }

      if (input !== '') {
        setValue((prev) => prev + input)
      }
    },
    { isActive: !disabled }
  )

  return (
    <Box borderStyle="round" borderColor={disabled ? 'gray' : 'cyan'} paddingX={1}>
      <Text color={disabled ? 'gray' : 'green'}>{'❯ '}</Text>
      {value === '' && placeholder ? <Text dimColor>{placeholder}</Text> : <Text>{value}</Text>}
    </Box>
  )
}

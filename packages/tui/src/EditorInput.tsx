import { Box, Text, useInput } from 'ink'
import { useRef, useState } from 'react'

export interface EditorInputProps {
  disabled?: boolean
  history?: string[]
  placeholder?: string
  onSubmit: (text: string) => void
}

const DEFAULT_PLACEHOLDER = '输入消息，回车发送（运行中回车插话，Esc 中断）'

export function EditorInput(props: EditorInputProps) {
  const [value, setValue] = useState('')
  // 用 ref 同步镜像最新输入：同一 tick 内连续到达多个按键或粘贴「文字+\r」时，
  // 回车回调读到的永远是最新缓冲，不会读到上一次渲染的旧闭包 value。
  const valueRef = useRef('')
  const [historyIndex, setHistoryIndex] = useState(-1)
  const disabled = props.disabled === true
  const placeholder = props.placeholder ?? DEFAULT_PLACEHOLDER

  const updateValue = (next: string | ((prev: string) => string)): void => {
    const resolved = typeof next === 'function' ? next(valueRef.current) : next
    valueRef.current = resolved
    setValue(resolved)
  }

  useInput(
    (input, key) => {
      if (key.return) {
        const text = valueRef.current.trim()
        if (text === '') {
          return
        }
        props.onSubmit(text)
        updateValue('')
        setHistoryIndex(-1)
        return
      }

      if (key.backspace || key.delete) {
        updateValue((prev) => prev.slice(0, -1))
        return
      }

      if (key.upArrow) {
        if (props.history && props.history.length > 0) {
          const nextIdx =
            historyIndex === -1 ? props.history.length - 1 : Math.max(0, historyIndex - 1)
          setHistoryIndex(nextIdx)
          updateValue(props.history[nextIdx] ?? '')
        }
        return
      }

      if (key.downArrow) {
        if (historyIndex !== -1 && props.history) {
          if (historyIndex + 1 >= props.history.length) {
            setHistoryIndex(-1)
            updateValue('')
          } else {
            setHistoryIndex(historyIndex + 1)
            updateValue(props.history[historyIndex + 1] ?? '')
          }
        }
        return
      }

      if (key.escape || key.leftArrow || key.rightArrow || key.tab || key.ctrl || key.meta) {
        return
      }

      if (input === '') return
      // Ink 会把同一批到达的「多字符 + 换行」合并成单个 input（key.return=false），
      // 例如粘贴 "/plugins\r"。这里按换行拆分：首段接上当前缓冲触发提交，剩余部分作为新输入。
      if (input.includes('\r') || input.includes('\n')) {
        const segments = input.split(/\r\n|\r|\n/)
        const candidate = (valueRef.current + (segments[0] ?? '')).trim()
        if (candidate) props.onSubmit(candidate)
        updateValue(segments.slice(1).join(''))
        setHistoryIndex(-1)
        return
      }
      updateValue((prev) => prev + input)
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

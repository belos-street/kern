import { useState } from 'react'
import { Box, Text, useInput, useWindowSize } from 'ink'
import type { ReasoningEffort } from '../types.ts'
import { truncateOverlayLine } from '../state/overlay-scroll.ts'

export interface StartupPickerModelOption {
  id: string
  label: string
  detail: string
}

export interface StartupPickerResult {
  modelId: string
  reasoningEffort?: ReasoningEffort
}

export interface StartupPickerProps {
  models: StartupPickerModelOption[]
  initialModelId: string
  initialReasoningEffort?: ReasoningEffort
  onConfirm: (result: StartupPickerResult) => void
  onCancel: () => void
}

export const STARTUP_PICKER_EFFORTS: Array<{ value: ReasoningEffort | undefined; label: string }> =
  [
    { value: undefined, label: '默认（不发送 reasoning_effort）' },
    { value: 'off', label: 'off（关闭模型思考）' },
    { value: 'low', label: 'low' },
    { value: 'medium', label: 'medium' },
    { value: 'high', label: 'high' },
    { value: 'xhigh', label: 'xhigh' }
  ]

type StartupPickerFocus = 'model' | 'effort'

function wrapIndex(index: number, length: number): number {
  if (length <= 0) {
    return 0
  }
  return ((index % length) + length) % length
}

export function StartupPicker(props: StartupPickerProps) {
  const windowSize = useWindowSize()
  const lineMaxWidth = Math.max(1, windowSize.columns - 6)

  const initialModelIndex = props.models.findIndex((model) => model.id === props.initialModelId)
  const initialEffortIndex = STARTUP_PICKER_EFFORTS.findIndex(
    (option) => option.value === props.initialReasoningEffort
  )

  const [selectedModelIndex, setSelectedModelIndex] = useState(
    initialModelIndex >= 0 ? initialModelIndex : 0
  )
  const [selectedEffortIndex, setSelectedEffortIndex] = useState(
    initialEffortIndex >= 0 ? initialEffortIndex : 0
  )
  const [focus, setFocus] = useState<StartupPickerFocus>('model')

  useInput((input, key) => {
    if (key.escape || (key.ctrl && input === 'c')) {
      props.onCancel()
      return
    }
    if (key.tab) {
      setFocus((prev) => (prev === 'model' ? 'effort' : 'model'))
      return
    }
    if (key.upArrow || key.downArrow) {
      const delta = key.downArrow ? 1 : -1
      if (focus === 'model') {
        setSelectedModelIndex((prev) => wrapIndex(prev + delta, props.models.length))
      } else {
        setSelectedEffortIndex((prev) => wrapIndex(prev + delta, STARTUP_PICKER_EFFORTS.length))
      }
      return
    }
    if (key.leftArrow) {
      setFocus('model')
      return
    }
    if (key.rightArrow) {
      setFocus('effort')
      return
    }
    if (key.return) {
      const model = props.models[selectedModelIndex] ?? props.models[0]
      if (!model) {
        return
      }
      const effort = STARTUP_PICKER_EFFORTS[selectedEffortIndex]?.value
      props.onConfirm({
        modelId: model.id,
        ...(effort !== undefined ? { reasoningEffort: effort } : {})
      })
    }
  })

  const modelOptions = props.models
  const effortOptions = STARTUP_PICKER_EFFORTS

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="cyanBright"
      paddingX={2}
      paddingY={1}>
      <Text bold color="cyanBright">
        {truncateOverlayLine('Kern 启动配置', lineMaxWidth)}
      </Text>
      <Text color={focus === 'model' ? 'cyanBright' : undefined}>
        {truncateOverlayLine(`${focus === 'model' ? '▸ ' : '  '}模型`, lineMaxWidth)}
      </Text>
      {modelOptions.map((model, index) => {
        const selected = index === selectedModelIndex
        return (
          <Text key={model.id}>
            {truncateOverlayLine(`${selected ? '◉' : '○'} ${model.label}`, lineMaxWidth)}
            {'  '}
            <Text dimColor>{truncateOverlayLine(model.detail, lineMaxWidth)}</Text>
          </Text>
        )
      })}
      <Text color={focus === 'effort' ? 'cyanBright' : undefined}>
        {truncateOverlayLine(`${focus === 'effort' ? '▸ ' : '  '}思考档位`, lineMaxWidth)}
      </Text>
      {effortOptions.map((effortOption, index) => {
        const selected = index === selectedEffortIndex
        return (
          <Text key={effortOption.label}>
            {truncateOverlayLine(`${selected ? '◉' : '○'} ${effortOption.label}`, lineMaxWidth)}
          </Text>
        )
      })}
      <Text dimColor>
        {truncateOverlayLine('↑↓ 选择 · Tab 切换分组 · Enter 开始 · Esc 退出', lineMaxWidth)}
      </Text>
    </Box>
  )
}

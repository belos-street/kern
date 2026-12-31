import { Box, Text, useWindowSize } from 'ink'
import type { ConfirmViewModel } from '../types.ts'
import { truncateOverlayLine } from '../state/overlay-scroll.ts'

export interface ConfirmPanelProps {
  confirm: ConfirmViewModel
}

const MAX_DETAIL_LINES = 8

export function ConfirmPanel(props: ConfirmPanelProps) {
  const windowSize = useWindowSize()
  const maxWidth = Math.max(1, windowSize.columns - 4)
  const detailLines = props.confirm.detail ? props.confirm.detail.split('\n') : []
  const visibleLines = detailLines.slice(0, MAX_DETAIL_LINES)
  const hiddenCount = detailLines.length - visibleLines.length
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="yellow" paddingX={1} marginTop={1}>
      <Text bold color="yellow">
        {truncateOverlayLine(props.confirm.title, maxWidth)}
      </Text>
      {visibleLines.map((line, index) => (
        <Text key={`detail-${index}`}>{truncateOverlayLine(line, maxWidth)}</Text>
      ))}
      {hiddenCount > 0 ? (
        <Text dimColor>{truncateOverlayLine(`… 还有 ${hiddenCount} 行`, maxWidth)}</Text>
      ) : null}
      <Text dimColor>Enter / Y 允许 · Esc / N 拒绝 · Ctrl+C 中断</Text>
    </Box>
  )
}

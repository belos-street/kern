import { useEffect, useState } from 'react'
import { Box, Text, useInput, useWindowSize } from 'ink'
import type { OverlayViewModel } from '../types.ts'
import {
  clampOverlayOffset,
  computeOverlayMaxVisibleLines,
  truncateOverlayLine
} from '../state/overlay-scroll.ts'

export interface OverlayPanelProps {
  overlay: OverlayViewModel
  maxVisibleLines?: number
}

export function OverlayPanel(props: OverlayPanelProps) {
  const windowSize = useWindowSize()
  const lineMaxWidth = Math.max(1, windowSize.columns - 4)
  const visibleCount = Math.max(
    1,
    props.maxVisibleLines ?? computeOverlayMaxVisibleLines(windowSize.rows)
  )

  const [offset, setOffset] = useState(0)

  useEffect(() => {
    setOffset(0)
  }, [props.overlay])

  const lineCount = props.overlay.lines.length
  const safeOffset = clampOverlayOffset(offset, lineCount, visibleCount)
  const visibleLines = props.overlay.lines.slice(safeOffset, safeOffset + visibleCount)

  useInput((input, key) => {
    if (key.upArrow) {
      setOffset((prev) => clampOverlayOffset(prev - 1, lineCount, visibleCount))
    } else if (key.downArrow) {
      setOffset((prev) => clampOverlayOffset(prev + 1, lineCount, visibleCount))
    }
  })

  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor="magenta"
      paddingX={1}
      marginTop={1}>
      <Text color="magenta">{truncateOverlayLine(props.overlay.title, lineMaxWidth)}</Text>
      {visibleLines.map((line, index) => (
        <Text key={`${safeOffset + index}`}>{truncateOverlayLine(line, lineMaxWidth)}</Text>
      ))}
      {lineCount > visibleCount ? (
        <Text dimColor>
          {truncateOverlayLine(
            `↑↓ 滚动 ${safeOffset + 1}-${Math.min(safeOffset + visibleCount, lineCount)}/${lineCount}`,
            lineMaxWidth
          )}
        </Text>
      ) : null}
    </Box>
  )
}

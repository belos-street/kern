import { Box, Text } from 'ink'

export interface ThinkingBlockProps {
  text: string
  status: 'streaming' | 'done'
  durationMs?: number
  expanded: boolean
}

function collapsedLabel(props: ThinkingBlockProps): string {
  if (typeof props.durationMs === 'number' && Number.isFinite(props.durationMs)) {
    return `▸ 已思考 ${(props.durationMs / 1000).toFixed(1)}s · ${props.text.length} 字（Tab 展开）`
  }
  return `▸ 已思考 · ${props.text.length} 字（Tab 展开）`
}

export function ThinkingBlock(props: ThinkingBlockProps) {
  if (!props.expanded) {
    return <Text dimColor>{collapsedLabel(props)}</Text>
  }
  return (
    <Box flexDirection="column" borderStyle="single" borderColor="gray" paddingX={1}>
      <Text dimColor italic>
        {props.text === '' ? '…' : props.text}
      </Text>
    </Box>
  )
}

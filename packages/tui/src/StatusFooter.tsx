import { Box, Text } from 'ink'

export interface StatusFooterProps {
  modelId: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheHitRate: number | null
  contextPercent: number | null
  contextWindow: number
  cwdLabel: string
  gitBranch?: string
  extensionStatuses: Array<{ key: string; text: string }>
  extensionCount: number
}

function contextLabel(props: StatusFooterProps): string {
  const percent = props.contextPercent === null ? '?' : `${props.contextPercent.toFixed(1)}%`
  return `ctx ${percent}/${props.contextWindow}k`
}

function contextColor(props: StatusFooterProps): 'red' | 'yellow' | undefined {
  if (props.contextPercent === null) return undefined
  if (props.contextPercent > 90) return 'red'
  if (props.contextPercent > 70) return 'yellow'
  return undefined
}

export function StatusFooter(props: StatusFooterProps) {
  const tokens = `↑${props.inputTokens} ↓${props.outputTokens}`
  const cache = props.cacheReadTokens > 0 ? ` R${props.cacheReadTokens}` : ''
  const hitRate = ` ${props.cacheHitRate === null ? 'CH—' : `CH${props.cacheHitRate.toFixed(1)}%`}`
  const secondLine =
    props.cwdLabel +
    (props.gitBranch ? ` (${props.gitBranch})` : '') +
    ` · 扩展 ${props.extensionCount} 个`
  const st = props.extensionStatuses.map((s) => s.text).join('  ')
  const secondLineFull = st === '' ? secondLine : `${secondLine} · ${st}`

  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between" width="100%">
        <Box flexDirection="row">
          <Text>
            {`${tokens}${cache}${hitRate} `}
            <Text color={contextColor(props)}>{contextLabel(props)}</Text>
          </Text>
        </Box>
        <Text color="cyan">{props.modelId}</Text>
      </Box>
      <Text dimColor>{secondLineFull}</Text>
    </Box>
  )
}

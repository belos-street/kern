import { Box, Text } from 'ink'
import type { StatusFooterProps } from '../types.ts'

const CONTEXT_WARN_PERCENT = 70
const CONTEXT_DANGER_PERCENT = 90

function contextLabel(props: StatusFooterProps): string {
  const percent = props.contextPercent === null ? '?' : `${props.contextPercent.toFixed(1)}%`
  return `ctx ${percent}/${props.contextWindow}k`
}

function contextColor(props: StatusFooterProps): 'red' | 'yellow' | undefined {
  if (props.contextPercent === null) return undefined
  if (props.contextPercent > CONTEXT_DANGER_PERCENT) return 'red'
  if (props.contextPercent > CONTEXT_WARN_PERCENT) return 'yellow'
  return undefined
}

export function StatusFooter(props: StatusFooterProps) {
  const tokens = `↑${props.inputTokens} ↓${props.outputTokens}`
  const cache = props.cacheReadTokens > 0 ? ` R${props.cacheReadTokens}` : ''
  const hitRate = ` ${props.cacheHitRate === null ? 'CH—' : `CH${props.cacheHitRate.toFixed(1)}%`}`
  const secondLine =
    props.cwdLabel +
    (props.gitBranch ? ` (${props.gitBranch})` : '') +
    (props.reasoningEffort ? ` · 思考 ${props.reasoningEffort}` : '') +
    ` · 扩展 ${props.extensionCount} 个`
  const st = props.extensionStatuses.map((s) => s.text).join('  ')
  const secondLineFull = st === '' ? secondLine : `${secondLine} · ${st}`

  return (
    <Box flexDirection="column" width="100%">
      <Box justifyContent="space-between" width="100%">
        <Box flexDirection="row">
          <Text>
            {`${tokens}${cache}${hitRate} `}
            <Text color={contextColor(props)}>{contextLabel(props)}</Text>
          </Text>
        </Box>
        <Text color="cyan">{`  ${props.modelId}`}</Text>
      </Box>
      <Text dimColor>{secondLineFull}</Text>
    </Box>
  )
}

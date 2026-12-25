import { Box, Text } from 'ink'
import { ThinkingBlock } from './ThinkingBlock.tsx'
import type { ChatEntry, ThinkingMode, ViewBlock } from './types.ts'

function renderBlock(block: ViewBlock, thinkingMode: ThinkingMode) {
  if (block.kind === 'thinking') {
    if (thinkingMode === 'hide') return null
    const expanded =
      thinkingMode === 'expand' || (thinkingMode === 'auto' && block.status === 'streaming')
    return (
      <ThinkingBlock
        key={block.key}
        text={block.text}
        status={block.status}
        durationMs={block.durationMs}
        expanded={expanded}
      />
    )
  }
  if (block.kind === 'text') {
    return (
      <Box key={block.key} marginBottom={1}>
        <Text>{block.text}</Text>
      </Box>
    )
  }

  const color = block.status === 'running' ? 'yellow' : block.isError ? 'red' : 'green'
  const mark = block.status === 'running' ? '◌' : block.isError ? '✗' : '✓'
  const suffix =
    block.status === 'done'
      ? ` · ${block.durationMs ?? 0}ms${block.isError ? '（失败）' : ''}`
      : ' 执行中…'
  return (
    <Box key={block.key} marginBottom={1}>
      <Text>
        <Text color={color}>{mark}</Text>
        <Text>{` ${block.toolName} `}</Text>
        <Text dimColor>{block.argsPreview}</Text>
        <Text color={color}>{suffix}</Text>
      </Text>
    </Box>
  )
}

export function ChatView(props: { entries: ChatEntry[]; thinkingMode: ThinkingMode }) {
  return (
    <Box flexDirection="column">
      {props.entries.map((entry) => {
        if (entry.role === 'user') {
          return (
            <Box key={entry.key} flexDirection="column" marginTop={1} marginBottom={1}>
              <Text color="blueBright">{`❯ ${entry.text}`}</Text>
            </Box>
          )
        }
        return (
          <Box key={entry.key} flexDirection="column">
            {entry.blocks.map((block) => renderBlock(block, props.thinkingMode))}
          </Box>
        )
      })}
    </Box>
  )
}

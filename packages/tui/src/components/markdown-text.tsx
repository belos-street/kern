import { memo, useMemo } from 'react'
import { Box, Text } from 'ink'
import { parseMarkdown, type MarkdownBlock, type MarkdownSpan } from '../state/markdown.ts'

export interface MarkdownTextProps {
  text: string
}

function renderSpans(spans: MarkdownSpan[]) {
  return spans.map((span, index) => (
    <Text
      key={`${index}`}
      bold={span.bold}
      italic={span.italic}
      color={span.code ? 'yellow' : undefined}>
      {span.text}
    </Text>
  ))
}

function renderBlock(block: MarkdownBlock, index: number) {
  if (block.type === 'code') {
    return (
      <Box key={`code-${index}`} marginY={0}>
        <Text color="cyan">{block.text === '' ? ' ' : block.text}</Text>
      </Box>
    )
  }
  if (block.type === 'heading') {
    return (
      <Text key={`heading-${index}`} bold color="cyan">
        {renderSpans(block.spans)}
      </Text>
    )
  }
  if (block.type === 'list-item') {
    return (
      <Text key={`list-${index}`}>
        <Text color="cyan">{`${block.marker} `}</Text>
        {renderSpans(block.spans)}
      </Text>
    )
  }
  return <Text key={`paragraph-${index}`}>{renderSpans(block.spans)}</Text>
}

/** 把 assistant 文本按最小 Markdown 子集渲染为 Ink 文本块。 */
export const MarkdownText = memo(function MarkdownText(props: MarkdownTextProps) {
  const blocks = useMemo(() => parseMarkdown(props.text), [props.text])
  if (blocks.length === 0) {
    return <Text>{props.text}</Text>
  }
  return <Box flexDirection="column">{blocks.map(renderBlock)}</Box>
})

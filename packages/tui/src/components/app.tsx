import { Box, Text, useInput } from 'ink'
import { ChatView } from './chat-view.tsx'
import { EditorInput } from './editor-input.tsx'
import { Spinner } from './spinner.tsx'
import { StatusFooter } from './status-footer.tsx'
import type { AppProps } from '../types.ts'

export function App(props: AppProps) {
  useInput((input, key) => {
    if (key.escape) {
      props.onAbort()
      return
    }
    if (key.tab) {
      props.onToggleThinking()
      return
    }
    if (key.ctrl && input === 'c') {
      if (props.isStreaming) props.onAbort()
      else props.onExit()
    }
  })

  return (
    <Box flexDirection="column">
      <ChatView entries={props.entries} thinkingMode={props.thinkingMode} />

      {props.overlay ? (
        <Box
          flexDirection="column"
          borderStyle="round"
          borderColor="magenta"
          paddingX={1}
          marginTop={1}>
          <Text color="magenta">{props.overlay.title}</Text>
          {props.overlay.lines.map((line, i) => (
            <Text key={`${props.overlay?.title ?? 'overlay'}-${i}`}>{line}</Text>
          ))}
        </Box>
      ) : null}

      {props.isStreaming ? (
        <Box marginTop={1}>
          <Spinner label={`${props.streamingLabel ?? '正在生成…'}（Esc 中断）`} />
        </Box>
      ) : null}

      <EditorInput
        history={props.history}
        placeholder={
          props.isStreaming
            ? '运行中输入将作为插话（steer）排队，Esc 中断'
            : '输入消息回车发送；/help 查看命令；Tab 切换思考折叠'
        }
        onSubmit={props.onSubmit}
      />

      <Box marginTop={1}>
        <StatusFooter {...props.footer} />
      </Box>
    </Box>
  )
}

import { Box, useInput } from 'ink'
import { ChatView } from './chat-view.tsx'
import { ConfirmPanel } from './confirm-panel.tsx'
import { EditorInput } from './editor-input.tsx'
import { OverlayPanel } from './overlay-panel.tsx'
import { Spinner } from './spinner.tsx'
import { StatusFooter } from './status-footer.tsx'
import type { AppProps } from '../types.ts'

export function App(props: AppProps) {
  const confirm = props.confirm ?? null

  useInput((input, key) => {
    if (confirm) {
      if (key.ctrl && input === 'c') {
        props.onAbort()
        return
      }
      if (key.escape || input === 'n' || input === 'N') {
        props.onConfirm?.(false)
        return
      }
      if (key.return || input === 'y' || input === 'Y') {
        props.onConfirm?.(true)
      }
      return
    }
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
      <ChatView
        entries={props.entries}
        thinkingMode={props.thinkingMode}
        markdown={props.markdown !== false}
      />

      {confirm ? (
        <ConfirmPanel confirm={confirm} />
      ) : props.overlay ? (
        <OverlayPanel overlay={props.overlay} />
      ) : null}

      {props.isStreaming ? (
        <Box marginTop={1}>
          <Spinner label={`${props.streamingLabel ?? '正在生成…'}（Esc 中断）`} />
        </Box>
      ) : null}

      <EditorInput
        disabled={confirm !== null}
        history={props.overlay || confirm ? [] : props.history}
        placeholder={
          confirm
            ? '请先确认上方操作（Enter / Y 允许，Esc / N 拒绝）'
            : props.isStreaming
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

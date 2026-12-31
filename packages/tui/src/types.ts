/** @kern/tui 自有的视图模型类型：不依赖 @kern/cli，由调用方把数据映射进来。 */
export type ViewBlock =
  | {
      kind: 'thinking'
      key: string
      contentIndex: number
      text: string
      status: 'streaming' | 'done'
      startedAt: number
      durationMs?: number
    }
  | { kind: 'text'; key: string; contentIndex: number; text: string }
  | {
      kind: 'tool'
      key: string
      toolCallId: string
      toolName: string
      argsPreview: string
      status: 'running' | 'done'
      isError?: boolean
      durationMs?: number
    }

export type ChatEntry =
  | { key: string; role: 'user'; text: string }
  | { key: string; role: 'assistant'; blocks: ViewBlock[] }

export type ThinkingMode = 'auto' | 'expand' | 'hide'

export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high' | 'xhigh'

export interface OverlayViewModel {
  title: string
  lines: string[]
}

export interface ConfirmViewModel {
  title: string
  detail?: string
}

export interface ChatViewProps {
  entries: ChatEntry[]
  thinkingMode: ThinkingMode
  markdown?: boolean
}

export interface StatusFooterProps {
  modelId: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheHitRate: number | null
  contextPercent: number | null
  contextWindow: number
  reasoningEffort?: ReasoningEffort
  cwdLabel: string
  gitBranch?: string
  extensionStatuses: Array<{ key: string; text: string }>
  extensionCount: number
}

export interface AppProps {
  entries: ChatEntry[]
  thinkingMode: ThinkingMode
  isStreaming: boolean
  streamingLabel?: string
  overlay: OverlayViewModel | null
  confirm?: ConfirmViewModel | null
  markdown?: boolean
  history: string[]
  footer: StatusFooterProps
  onSubmit: (text: string) => void
  onAbort: () => void
  onExit: () => void
  onToggleThinking: () => void
  onConfirm?: (allow: boolean) => void
}

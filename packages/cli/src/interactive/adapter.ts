/**
 * 交互模式的事件 → 视图块归约器：把 AgentEvent 流折叠成 ChatViewState，
 * 全部以不可变方式更新，绝不原地修改传入的 state。
 */

import type { AgentEvent } from '@kern/agent'

/** 聊天视图里的一个内容块：thinking / text / tool 三选一。 */
export type ChatBlock =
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

/** 聊天视图的完整状态。 */
export interface ChatViewState {
  blocks: ChatBlock[]
  assistantSeq: number
  activeAssistant: boolean
}

/** 初始视图状态。 */
export function createChatViewState(): ChatViewState {
  return { blocks: [], assistantSeq: -1, activeAssistant: false }
}

/** 生成 thinking 块的 key。 */
function thinkingKey(seq: number, contentIndex: number): string {
  return 'th-' + seq + '-' + contentIndex
}

/** 生成 text 块的 key。 */
function textKey(seq: number, contentIndex: number): string {
  return 'tx-' + seq + '-' + contentIndex
}

/**
 * 把一个 AgentEvent 归约进 state，返回新 state；
 * 没有任何变化的事件一律返回原 state 引用。
 */
export function applyAgentEvent(state: ChatViewState, event: AgentEvent): ChatViewState {
  switch (event.type) {
    case 'message_start': {
      if (event.message.role !== 'assistant') return state
      return {
        ...state,
        assistantSeq: state.assistantSeq + 1,
        activeAssistant: true,
        blocks: state.blocks
      }
    }
    case 'message_end': {
      if (event.message.role !== 'assistant') return state
      const blocks = state.blocks.map((block) =>
        block.kind === 'thinking' && block.status === 'streaming'
          ? { ...block, status: 'done' as const }
          : block
      )
      return { ...state, activeAssistant: false, blocks }
    }
    case 'message_update': {
      if (!state.activeAssistant) return state
      const inner = event.assistantMessageEvent
      switch (inner.type) {
        case 'thinking_start': {
          const key = thinkingKey(state.assistantSeq, inner.contentIndex)
          if (state.blocks.some((b) => b.kind === 'thinking' && b.key === key)) return state
          const block: ChatBlock = {
            kind: 'thinking',
            key,
            contentIndex: inner.contentIndex,
            text: '',
            status: 'streaming',
            startedAt: Date.now()
          }
          return { ...state, blocks: [...state.blocks, block] }
        }
        case 'thinking_delta': {
          const key = thinkingKey(state.assistantSeq, inner.contentIndex)
          const index = state.blocks.findIndex((b) => b.kind === 'thinking' && b.key === key)
          if (index < 0) return state
          const blocks = state.blocks.map((b, i) =>
            i === index && b.kind === 'thinking' ? { ...b, text: b.text + inner.delta } : b
          )
          return { ...state, blocks }
        }
        case 'thinking_end': {
          const key = thinkingKey(state.assistantSeq, inner.contentIndex)
          const index = state.blocks.findIndex((b) => b.kind === 'thinking' && b.key === key)
          if (index < 0) return state
          const blocks = state.blocks.map((b, i) => {
            if (i !== index || b.kind !== 'thinking') return b
            return {
              ...b,
              status: 'done' as const,
              durationMs: Math.max(0, Date.now() - b.startedAt)
            }
          })
          return { ...state, blocks }
        }
        case 'text_delta': {
          const closed = state.blocks.map((b) =>
            b.kind === 'thinking' && b.status === 'streaming'
              ? { ...b, status: 'done' as const }
              : b
          )
          const key = textKey(state.assistantSeq, inner.contentIndex)
          const index = closed.findIndex((b) => b.kind === 'text' && b.key === key)
          let blocks: ChatBlock[]
          if (index >= 0) {
            blocks = closed.map((b, i) =>
              i === index && b.kind === 'text' ? { ...b, text: b.text + inner.delta } : b
            )
          } else {
            blocks = [
              ...closed,
              { kind: 'text', key, contentIndex: inner.contentIndex, text: inner.delta }
            ]
          }
          return { ...state, blocks }
        }
        default:
          return state
      }
    }
    case 'tool_execution_start': {
      const block: ChatBlock = {
        kind: 'tool',
        key: 'tool-' + event.toolCallId,
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        argsPreview: (JSON.stringify(event.args) ?? '').slice(0, 80),
        status: 'running'
      }
      return { ...state, blocks: [...state.blocks, block] }
    }
    case 'tool_execution_end': {
      const key = 'tool-' + event.toolCallId
      const index = state.blocks.findIndex((b) => b.kind === 'tool' && b.key === key)
      if (index < 0) return state
      const blocks = state.blocks.map((b, i) => {
        if (i !== index || b.kind !== 'tool') return b
        return {
          ...b,
          status: 'done' as const,
          isError: event.isError,
          durationMs: event.durationMs
        }
      })
      return { ...state, blocks }
    }
    default:
      return state
  }
}

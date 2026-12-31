/**
 * 非交互输出模式：print（只输出文本，错误到 stderr）与 json（每个 AgentEvent 一行 JSON）。
 * 支持可选的思考流（--thinking，灰色输出）与工具执行摘要（--show-tools，写到 stderr 不污染正文）。
 */

import type { AgentEvent } from '@kern/agent'
import type { AgentSession } from './agent-session.ts'

export type OutputMode = 'text' | 'json'

export interface PrintModeOptions {
  mode: OutputMode
  prompt: string
  /** text 模式下流式打印思考过程（thinking_delta） */
  thinking?: boolean
  /** text 模式下把工具调用摘要写到 stderr（stdout 仍保持干净的回答文本） */
  showTools?: boolean
  /** 是否启用 ANSI 颜色；默认取 process.stdout.isTTY，测试可显式注入 */
  isTTY?: boolean
  /** stderr 是否启用 ANSI 颜色；默认取 options.isTTY 或 process.stderr.isTTY */
  stderrIsTTY?: boolean
  stdout?: (chunk: string) => void
  stderr?: (chunk: string) => void
}

export interface PrintModeResult {
  exitCode: number
}

/** JSON 模式事件：移除 message_update 里体积膨胀的 cumulative partial 快照。 */
export function toJsonEvent(event: AgentEvent): unknown {
  if (event.type !== 'message_update') return event
  const assistantEvent = event.assistantMessageEvent
  if ('partial' in assistantEvent) {
    const { partial: _partial, ...rest } = assistantEvent
    return { type: 'message_update', assistantMessageEvent: rest }
  }
  return { type: 'message_update', assistantMessageEvent: assistantEvent }
}

function formatToolPreview(args: unknown): string {
  let text: string
  try {
    text = JSON.stringify(args) ?? ''
  } catch {
    text = String(args)
  }
  const singleLine = text.replace(/\s+/g, ' ')
  return singleLine.length > 100 ? `${singleLine.slice(0, 100)}…` : singleLine
}

export async function runPrintMode(
  session: AgentSession,
  options: PrintModeOptions
): Promise<PrintModeResult> {
  const writeOut =
    options.stdout ??
    ((chunk: string) => {
      process.stdout.write(chunk)
    })
  const writeErr =
    options.stderr ??
    ((chunk: string) => {
      process.stderr.write(chunk)
    })

  const isTTY = options.isTTY ?? Boolean(process.stdout.isTTY)
  const stderrIsTTY = options.stderrIsTTY ?? options.isTTY ?? Boolean(process.stderr.isTTY)
  const DIM = isTTY ? '\x1b[2m\x1b[90m' : ''
  const RESET = isTTY ? '\x1b[0m' : ''
  const TOOL_DIM = stderrIsTTY ? '\x1b[2m' : ''
  const TOOL_RESET = stderrIsTTY ? '\x1b[0m' : ''

  let wroteText = false
  let wroteThinking = false
  let inThinking = false
  let errorMessage: string | undefined
  let aborted = false

  const closeThinking = (): void => {
    if (!inThinking) return
    writeOut(`${RESET}\n\n`)
    inThinking = false
  }

  const unsubscribe = session.subscribe((event) => {
    if (options.mode === 'json') {
      writeOut(`${JSON.stringify(toJsonEvent(event))}\n`)
    } else if (event.type === 'message_update') {
      const inner = event.assistantMessageEvent
      if (inner.type === 'thinking_delta' && options.thinking) {
        if (!inThinking) {
          writeOut(`${wroteText || wroteThinking ? '\n\n' : ''}${DIM}▸ 思考过程\n`)
          inThinking = true
          wroteThinking = true
        }
        writeOut(inner.delta)
        return
      }
      if (inner.type === 'text_delta') {
        closeThinking()
        writeOut(inner.delta)
        wroteText = true
        return
      }
    }

    if (options.mode !== 'json' && event.type === 'tool_execution_start') {
      closeThinking()
    }
    if (options.mode !== 'json' && options.showTools && event.type === 'tool_execution_start') {
      writeErr(`${TOOL_DIM}▸ ${event.toolName} ${formatToolPreview(event.args)}${TOOL_RESET}\n`)
      return
    }
    if (options.mode !== 'json' && options.showTools && event.type === 'tool_execution_end') {
      const mark = event.isError ? '✗' : '✓'
      const tail = event.isError ? ' (失败)' : ''
      writeErr(
        `${TOOL_DIM}${mark} ${event.toolName} ${event.durationMs ?? 0}ms${tail}${TOOL_RESET}\n`
      )
      return
    }

    if (event.type === 'message_end' && event.message.role === 'assistant') {
      if (event.message.stopReason === 'aborted') {
        aborted = true
      } else if (event.message.errorMessage) {
        errorMessage = event.message.errorMessage
      }
    }
  })

  try {
    await session.prompt(options.prompt)
  } catch (error) {
    errorMessage = error instanceof Error ? error.message : String(error)
  } finally {
    unsubscribe()
  }

  closeThinking()
  if (options.mode === 'text' && wroteText) writeOut('\n')
  if (errorMessage) {
    if (options.mode === 'text') writeErr(`Error: ${errorMessage}\n`)
    return { exitCode: 1 }
  }
  if (aborted) return { exitCode: 130 }
  return { exitCode: 0 }
}

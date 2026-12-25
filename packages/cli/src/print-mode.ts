/**
 * 非交互输出模式：print（只输出文本，错误到 stderr）与 json（每个 AgentEvent 一行 JSON）。
 * 对齐 PI 的 print / JSON 模式最小切片。
 */

import type { AgentEvent } from '@kern/agent'
import type { AgentSession } from './agent-session.ts'

export type OutputMode = 'text' | 'json'

export interface PrintModeOptions {
  mode: OutputMode
  prompt: string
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

  let wroteText = false
  let errorMessage: string | undefined

  const unsubscribe = session.subscribe((event) => {
    if (options.mode === 'json') {
      writeOut(`${JSON.stringify(toJsonEvent(event))}\n`)
      return
    }
    if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
      writeOut(event.assistantMessageEvent.delta)
      wroteText = true
      return
    }
    if (
      event.type === 'message_end' &&
      event.message.role === 'assistant' &&
      event.message.errorMessage
    ) {
      errorMessage = event.message.errorMessage
    }
  })

  try {
    await session.prompt(options.prompt)
  } catch (error) {
    errorMessage = error instanceof Error ? error.message : String(error)
  } finally {
    unsubscribe()
  }

  if (options.mode === 'text' && wroteText) writeOut('\n')
  if (errorMessage) writeErr(`Error: ${errorMessage}\n`)
  return { exitCode: errorMessage ? 1 : 0 }
}

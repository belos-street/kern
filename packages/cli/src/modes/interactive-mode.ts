/**
 * 交互模式入口：TTY 下挂载 @kern/tui（React Ink），非 TTY（管道/重定向）自动回落到 print 模式。
 */

import { homedir } from 'node:os'
import type { ReasoningEffort } from '@kern/ai'
import { mountTuiApp, type AppProps, type TuiMountHandle } from '@kern/tui'
import type { AgentSession } from '../agent-session.ts'
import type { ExtensionRunner } from '../extensions/runner.ts'
import { InteractiveController } from '../interactive/controller.ts'
import { runPrintMode, type OutputMode } from '../print-mode.ts'
import type { SkillInfo } from '../skills.ts'

export interface InteractiveModeOptions {
  initialPrompt?: string
  reasoningEffort?: ReasoningEffort
  extensionRunner?: ExtensionRunner | null
  skills?: SkillInfo[]
  mode?: OutputMode
  thinking?: boolean
  showTools?: boolean
  markdown?: boolean
  mcpLogs?: () => string[]
  cwdLabel?: string
  gitBranch?: string
  stdinIsTTY?: boolean
  stdoutIsTTY?: boolean
  onBeforeFallback?: () => Promise<void> | void
  onNewPrompt?: () => void
  onControllerReady?: (controller: InteractiveController) => Promise<void> | void
  /** 测试注入：默认使用真实 Ink 挂载。 */
  mountTui?: (initialProps: AppProps) => TuiMountHandle
}

export interface InteractiveModeResult {
  exitCode: number
}

export function shortenCwdLabel(cwd: string): string {
  const home = homedir()
  return cwd === home ? '~' : cwd.startsWith(`${home}/`) ? `~${cwd.slice(home.length)}` : cwd
}

export function getGitBranch(cwd: string): string | undefined {
  try {
    const result = Bun.spawnSync(['git', 'symbolic-ref', '--short', '-q', 'HEAD'], {
      cwd,
      stdout: 'pipe',
      stderr: 'ignore'
    })
    if (result.exitCode !== 0) return undefined
    const branch = Buffer.from(result.stdout).toString('utf8').trim()
    return branch || undefined
  } catch {
    return undefined
  }
}

export async function runInteractiveMode(
  session: AgentSession,
  options: InteractiveModeOptions = {}
): Promise<InteractiveModeResult> {
  const stdinTty = options.stdinIsTTY ?? Boolean(process.stdin.isTTY)
  const stdoutTty = options.stdoutIsTTY ?? Boolean(process.stdout.isTTY)

  if (!stdinTty || !stdoutTty) {
    await options.onBeforeFallback?.()
    if (options.initialPrompt) {
      const result = await runPrintMode(session, {
        mode: options.mode ?? 'text',
        prompt: options.initialPrompt,
        thinking: options.thinking === true,
        showTools: options.showTools === true
      })
      return { exitCode: result.exitCode }
    }
    process.stderr.write(
      '当前为非交互终端（非 TTY），请用 -p "<prompt>" 指定任务或加 --json 使用 JSON 流输出。\n'
    )
    return { exitCode: 1 }
  }

  let finish: () => void = () => {}
  const exitPromise = new Promise<void>((resolve) => {
    finish = resolve
  })

  const controller = new InteractiveController(session, {
    cwdLabel: options.cwdLabel ?? shortenCwdLabel(session.cwd),
    ...(options.reasoningEffort !== undefined ? { reasoningEffort: options.reasoningEffort } : {}),
    extensionRunner: options.extensionRunner ?? null,
    ...(options.skills !== undefined ? { skills: options.skills } : {}),
    ...(options.mcpLogs !== undefined ? { mcpLogs: options.mcpLogs } : {}),
    ...(options.gitBranch !== undefined
      ? { gitBranch: options.gitBranch }
      : { gitBranch: getGitBranch(session.cwd) }),
    ...(options.onNewPrompt !== undefined ? { onNewPrompt: options.onNewPrompt } : {}),
    onExit: () => finish()
  })

  const buildProps = (): AppProps => ({
    ...controller.getViewState(),
    markdown: options.markdown !== false,
    onSubmit: (text: string) => {
      void controller.submit(text)
    },
    onAbort: () => controller.abort(),
    onExit: () => controller.close(),
    onToggleThinking: () => controller.toggleThinking(),
    onConfirm: (allow: boolean) => controller.resolveConfirm(allow)
  })

  const handle = (options.mountTui ?? mountTuiApp)(buildProps())
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const scheduleUpdate = (): void => {
    if (closed || timer !== undefined) return
    timer = setTimeout(() => {
      timer = undefined
      if (!closed) handle.update(buildProps())
    }, 30)
  }
  const unsubscribe = controller.subscribe(scheduleUpdate)

  try {
    await options.onControllerReady?.(controller)
    if (options.initialPrompt) {
      void controller.submit(options.initialPrompt)
    }
    await exitPromise
  } finally {
    closed = true
    if (timer !== undefined) clearTimeout(timer)
    unsubscribe()
    handle.unmount()
    controller.dispose()
  }
  return { exitCode: controller.exitCode }
}

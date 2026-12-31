#!/usr/bin/env bun
/**
 * Kern CLI（最小 harness）：print / JSON 非交互模式、React Ink 交互 TUI 模式、扩展加载与本地模型查询。
 * 用法：kern -p "prompt" | kern --json "prompt" | kern -tui | kern --list-models --base-url http://localhost:1234/v1
 */

import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { createModels, openaiCompatibleModel, openaiCompatibleProvider } from '@kern/ai'
import type { Model, ReasoningEffort, StreamOptions } from '@kern/ai'
import type { AgentTool, BeforeToolCallContext } from '@kern/agent'
import { mountStartupPicker } from '@kern/tui'
import { AgentSession } from './agent-session.ts'
import { loadEnvFiles } from './env.ts'
import { discoverExtensionFiles, loadExtensionRunner } from './extensions/loader.ts'
import type { ExtensionRunner } from './extensions/runner.ts'
import { renderHelp, shouldUseColor } from './help.ts'
import { loadMcpRuntime } from './mcp.ts'
import {
  detectLocalModelContextWindow,
  parseReasoningEffort,
  parseReasoningEffortEnv,
  resolveConnectionConfig,
  resolveKnownModelContextWindow
} from './model-config.ts'
import { runInteractiveMode } from './modes/interactive-mode.ts'
import { runPrintMode, type OutputMode } from './print-mode.ts'
import { SessionManager } from './session-manager.ts'
import { discoverSkills, skillIndexEntries } from './skills.ts'
import { expandSkillCommand, renderSkillIndex } from './skills-format.ts'
import { buildSystemPrompt, loadContextFiles } from './system-prompt.ts'
import { createSessionTodoStore } from './todo-store.ts'
import { createOptionalTools } from './tools/extended.ts'
import { createTools } from './tools/index.ts'

const DEFAULT_CONTEXT_WINDOW = 128_000

interface CliArgs {
  mode: OutputMode
  prompt?: string
  cwd?: string
  session?: string
  continueSession: boolean
  model?: string
  baseUrl?: string
  apiKey?: string
  noApiKey: boolean
  listModels: boolean
  thinking: boolean
  showTools: boolean
  markdown: boolean
  printExplicit?: boolean
  interactive: boolean
  local: boolean
  choose: boolean
  reasoningEffort?: ReasoningEffort
  extensions: string[]
  trustProjectExtensions: boolean
  maxTurns?: number
  contextWindow?: number
  version: boolean
  help: boolean
  /** 用户显式传了 --json 或 --mode 时置 true，避免后面的 -p 把输出模式覆盖回 text */
  modeExplicit?: boolean
}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    mode: 'text',
    continueSession: false,
    noApiKey: false,
    listModels: false,
    thinking: false,
    showTools: false,
    markdown: true,
    interactive: false,
    local: false,
    choose: false,
    extensions: [],
    trustProjectExtensions: false,
    version: false,
    help: false
  }
  const positional: string[] = []
  let index = 0

  const takeValue = (flag: string): string => {
    const value = argv[index + 1]
    if (value === undefined || value === '') throw new Error(`Missing value for ${flag}`)
    index += 1
    return value
  }

  while (index < argv.length) {
    const token = argv[index]!
    if (token === '--') {
      positional.push(...argv.slice(index + 1))
      break
    }
    switch (token) {
      case '-h':
      case '--help':
        args.help = true
        break
      case '-v':
      case '--version':
        args.version = true
        break
      case '-p':
      case '--print':
        args.printExplicit = true
        if (!args.modeExplicit) args.mode = 'text'
        break
      case '--no-markdown':
        args.markdown = false
        break
      case '--json':
        args.mode = 'json'
        args.modeExplicit = true
        break
      case '-i':
      case '--interactive':
      case '-tui':
      case '--tui':
        args.interactive = true
        break
      case '--local':
        args.local = true
        break
      case '--choose':
        args.choose = true
        break
      case '--extension':
        args.extensions.push(takeValue(token))
        break
      case '--trust-project-extensions':
        args.trustProjectExtensions = true
        break
      case '--thinking':
        args.thinking = true
        break
      case '--reasoning-effort':
        args.reasoningEffort = parseReasoningEffort(takeValue(token), '--reasoning-effort')
        break
      case '--show-tools':
        args.showTools = true
        break
      case '--max-turns': {
        args.maxTurns = parsePositiveInteger(takeValue(token), '--max-turns')
        break
      }
      case '--context-window': {
        args.contextWindow = parsePositiveInteger(takeValue(token), '--context-window')
        break
      }
      case '--no-api-key':
        args.noApiKey = true
        break
      case '--list-models':
        args.listModels = true
        break
      case '--mode': {
        const value = takeValue(token)
        if (value !== 'text' && value !== 'json') {
          throw new Error(`Invalid --mode "${value}"; expected "text" or "json"`)
        }
        args.mode = value
        args.modeExplicit = true
        break
      }
      case '--cwd':
        args.cwd = takeValue(token)
        break
      case '--session':
        args.session = takeValue(token)
        break
      case '-c':
      case '--continue':
        args.continueSession = true
        break
      case '--model':
        args.model = takeValue(token)
        break
      case '--base-url':
        args.baseUrl = takeValue(token)
        break
      case '--api-key':
        args.apiKey = takeValue(token)
        break
      default:
        if (token.startsWith('-') && token !== '-') {
          throw new Error(`Unknown option: ${token}`)
        }
        positional.push(token)
        break
    }
    index += 1
  }

  const prompt = positional.join(' ').trim()
  if (prompt !== '') args.prompt = prompt
  return args
}

function parsePositiveInteger(raw: string, flag: string): number {
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`Invalid ${flag} "${raw}"; expected a positive integer`)
  }
  return n
}

function readCliVersion(): string {
  const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8')
  const parsed = JSON.parse(raw) as { version?: unknown }
  return typeof parsed.version === 'string' ? parsed.version : '0.0.0'
}

/**
 * OpenAI-compatible 请求头：始终带 kern User-Agent；OpenCode 端点额外带稳定会话头，
 * 用于路由与 prompt 缓存（OpenCode Go 缺少 x-opencode-session 会直接 HTTP 400）。
 */
export function buildOpenAICompatibleHeaders(
  baseUrl: string,
  sessionId: string,
  version: string = readCliVersion()
): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': `kern/${version}` }
  try {
    const hostname = new URL(baseUrl).hostname
    if (hostname === 'opencode.ai' || hostname.endsWith('.opencode.ai')) {
      headers['x-opencode-session'] = sessionId
    }
  } catch {
    // 非法 URL 交给 fetch 报错，这里只决定是否附加 OpenCode 会话头
  }
  return headers
}

/** 只在调用方未显式指定思考档位时注入 CLI 全局默认（如摘要请求显式传 off 不被覆盖）。 */
export function applyDefaultReasoningEffort(
  options: StreamOptions | undefined,
  reasoningEffort: ReasoningEffort | undefined
): StreamOptions | undefined {
  if (reasoningEffort === undefined || options?.reasoningEffort !== undefined) return options
  return { ...options, reasoningEffort }
}

/** 可随当前会话切换的 provider headers（provider 每次请求时读取同一对象）。 */
export function createMutableProviderHeaders(
  baseUrl: string,
  initialSessionId: string
): { headers: Record<string, string>; setSessionId: (sessionId: string) => void } {
  const headers = buildOpenAICompatibleHeaders(baseUrl, initialSessionId)
  return {
    headers,
    setSessionId(sessionId: string): void {
      const next = buildOpenAICompatibleHeaders(baseUrl, sessionId)
      for (const key of Object.keys(headers)) delete headers[key]
      Object.assign(headers, next)
    }
  }
}

function parseContextWindowEnv(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  return parsePositiveInteger(raw.trim(), 'KERN_CONTEXT_WINDOW')
}

async function resolveModelContextWindow(
  connection: { modelId: string; baseUrl: string },
  explicitContextWindow: number | undefined
): Promise<number> {
  return (
    explicitContextWindow ??
    parseContextWindowEnv(process.env.KERN_CONTEXT_WINDOW) ??
    (await detectLocalModelContextWindow(connection.baseUrl, connection.modelId)) ??
    resolveKnownModelContextWindow(connection.modelId) ??
    DEFAULT_CONTEXT_WINDOW
  )
}

async function listModels(baseUrl: string, apiKey: string): Promise<number> {
  const root = baseUrl.replace(/\/+$/, '')
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...buildOpenAICompatibleHeaders(baseUrl, randomUUID())
  }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`

  try {
    const response = await fetch(`${root}/models`, { headers })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      process.stderr.write(
        `Error: failed to list models (HTTP ${response.status})${text ? `: ${text.slice(0, 300)}` : ''}\n`
      )
      return 1
    }
    const payload = (await response.json()) as { data?: unknown }
    if (!Array.isArray(payload.data)) {
      process.stderr.write('Error: unexpected /models response (expected { "data": [...] })\n')
      return 1
    }
    for (const item of payload.data) {
      if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
        process.stdout.write(`${(item as { id: string }).id}\n`)
      }
    }
    return 0
  } catch (error) {
    process.stderr.write(
      `Error: cannot reach ${root}/models (${error instanceof Error ? error.message : String(error)})\n`
    )
    return 1
  }
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  loadEnvFiles()

  let args: CliArgs
  try {
    args = parseArgs(argv)
  } catch (error) {
    process.stderr.write(
      `Error: ${error instanceof Error ? error.message : String(error)}\n\n${renderHelp(shouldUseColor(process.stderr))}`
    )
    return 1
  }

  if (args.help) {
    process.stdout.write(renderHelp(shouldUseColor(process.stdout)))
    return 0
  }
  if (args.version) {
    process.stdout.write(`kern ${readCliVersion()}\n`)
    return 0
  }
  if (args.session && args.continueSession) {
    process.stderr.write('Error: --continue 与 --session 不能同时使用。\n')
    return 1
  }
  if (args.choose) {
    if (args.prompt !== undefined || args.mode === 'json' || args.listModels) {
      process.stderr.write(
        'Error: --choose 只能用于交互 TUI 模式，不能与 -p / --json / --list-models 同用。\n'
      )
      return 1
    }
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      process.stderr.write(
        'Error: --choose 需要交互终端（TTY）；非交互环境请改用 --local / --model / --reasoning-effort。\n'
      )
      return 1
    }
  }

  const markdownEnabled =
    args.markdown && process.env.KERN_MARKDOWN !== '0' && process.env.KERN_MARKDOWN !== 'false'
  const wantsInteractive =
    args.interactive ||
    args.choose ||
    (!args.prompt && !args.printExplicit && process.stdin.isTTY && process.stdout.isTTY)
  if (!args.prompt && !args.listModels && !wantsInteractive) {
    process.stderr.write(renderHelp(shouldUseColor(process.stderr)))
    return 1
  }

  const connectionEnv = {
    KERN_MODEL: process.env.KERN_MODEL,
    DEFAULT_MODEL: process.env.DEFAULT_MODEL,
    KERN_BASE_URL: process.env.KERN_BASE_URL,
    OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
    KERN_API_KEY: process.env.KERN_API_KEY,
    OPENCODE_API_KEY: process.env.OPENCODE_API_KEY,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    LOCAL_MODEL: process.env.LOCAL_MODEL,
    LOCAL_BASE_URL: process.env.LOCAL_BASE_URL
  }
  const connectionOverrides = {
    noApiKey: args.noApiKey,
    ...(args.model !== undefined ? { model: args.model } : {}),
    ...(args.baseUrl !== undefined ? { baseUrl: args.baseUrl } : {}),
    ...(args.apiKey !== undefined ? { apiKey: args.apiKey } : {})
  }
  const nonLocalConnection = resolveConnectionConfig(
    { local: false, ...connectionOverrides },
    connectionEnv
  )
  const localConnection = resolveConnectionConfig(
    { local: true, ...connectionOverrides },
    connectionEnv
  )
  const primaryConnection = args.local ? localConnection : nonLocalConnection

  if (args.listModels) {
    return listModels(primaryConnection.baseUrl, primaryConnection.apiKey)
  }

  const initialReasoningEffort =
    args.reasoningEffort ?? parseReasoningEffortEnv(process.env.KERN_REASONING_EFFORT)
  let connection = primaryConnection
  let contextWindow: number
  let reasoningEffort: ReasoningEffort | undefined = initialReasoningEffort

  if (args.choose) {
    const defaultContextWindow = await resolveModelContextWindow(
      nonLocalConnection,
      args.contextWindow
    )
    const localContextWindow = await resolveModelContextWindow(localConnection, args.contextWindow)
    const picked = await mountStartupPicker({
      models: [
        {
          id: 'default',
          label: nonLocalConnection.modelId,
          detail: `${nonLocalConnection.baseUrl} · ctx ${Math.max(1, Math.round(defaultContextWindow / 1000))}k`
        },
        {
          id: 'local',
          label: localConnection.modelId,
          detail: `${localConnection.baseUrl} · ctx ${Math.max(1, Math.round(localContextWindow / 1000))}k`
        }
      ],
      initialModelId: args.local ? 'local' : 'default',
      ...(initialReasoningEffort !== undefined ? { initialReasoningEffort } : {})
    })
    if (!picked) return 0
    if (picked.modelId === 'local') {
      connection = localConnection
      contextWindow = localContextWindow
    } else {
      connection = nonLocalConnection
      contextWindow = defaultContextWindow
    }
    reasoningEffort = picked.reasoningEffort
  } else {
    contextWindow = await resolveModelContextWindow(connection, args.contextWindow)
  }

  const { modelId, baseUrl, apiKey } = connection

  let existingSessionManager: SessionManager | undefined = args.session
    ? SessionManager.open(resolve(args.session))
    : undefined
  const cwd = args.cwd
    ? resolve(args.cwd)
    : existingSessionManager
      ? existingSessionManager.header.cwd
      : process.cwd()
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
    process.stderr.write(
      `Error: 工作目录不存在或不是目录: ${cwd}\n请先用 mkdir -p 创建该目录，或用 --cwd 指定一个已存在的目录。\n`
    )
    return 1
  }
  if (args.continueSession && !existingSessionManager) {
    const warnSkip = (file: string, error: unknown): void => {
      process.stderr.write(
        `Warning: 跳过损坏的会话文件 ${file}: ${error instanceof Error ? error.message : String(error)}\n`
      )
    }
    const candidates = SessionManager.list(cwd, { onInvalid: warnSkip })
    for (const item of candidates) {
      try {
        const opened = SessionManager.open(item.file)
        if (!opened.getAllEntries().some((entry) => entry.type === 'message')) {
          process.stderr.write(`Warning: 跳过空会话文件 ${item.file}\n`)
          continue
        }
        opened.buildMessages()
        existingSessionManager = opened
        break
      } catch (error) {
        warnSkip(item.file, error)
      }
    }
    if (!existingSessionManager) {
      process.stderr.write('未找到当前目录的历史会话，已新建会话。\n')
    }
  }

  const skills = discoverSkills(cwd, {
    warn: (message) => process.stderr.write(`${message}\n`)
  })

  let resolvedPrompt = args.prompt
  if (resolvedPrompt !== undefined) {
    const expanded = expandSkillCommand(resolvedPrompt, skills)
    if (expanded.matched) {
      if (expanded.error) {
        process.stderr.write(`Error: ${expanded.error}\n`)
        return 1
      }
      if (expanded.text === undefined) {
        process.stderr.write('Error: 技能正文为空，无法展开 /skill: 命令。\n')
        return 1
      }
      resolvedPrompt = expanded.text
    }
  }

  let resolvedSessionManager: SessionManager =
    existingSessionManager ?? SessionManager.inMemory(cwd)
  let sessionRef: AgentSession | undefined
  let finalSessionReady = false
  const pendingCustomEntries: Array<{ customType: string; data: unknown }> = []
  const currentSessionManager = (): SessionManager =>
    sessionRef?.sessionManager ?? resolvedSessionManager
  const appendSessionEntry = (customType: string, data: unknown): void => {
    if (sessionRef || finalSessionReady) {
      currentSessionManager().appendCustom(customType, data)
    } else {
      pendingCustomEntries.push({ customType, data })
    }
  }
  const todoStore = createSessionTodoStore(currentSessionManager)

  const extensionFiles = [
    ...(args.trustProjectExtensions ? discoverExtensionFiles(cwd) : []),
    ...args.extensions
  ]
  let extensionRunner: ExtensionRunner | null = null
  let refreshExtensionsUi: (() => void) | undefined
  if (extensionFiles.length > 0) {
    try {
      extensionRunner = await loadExtensionRunner(extensionFiles, {
        cwd,
        onChange: () => refreshExtensionsUi?.(),
        onAppendEntry: appendSessionEntry
      })
    } catch (error) {
      process.stderr.write(
        `Error: 扩展加载失败: ${error instanceof Error ? error.message : String(error)}\n`
      )
      return 1
    }
  }

  const mcpLogLines: string[] = []
  const mcpRuntime = await loadMcpRuntime(
    cwd,
    wantsInteractive
      ? {
          onStderr: (_server, line) => {
            mcpLogLines.push(line)
            if (mcpLogLines.length > 50) mcpLogLines.shift()
          }
        }
      : {}
  )
  for (const warning of mcpRuntime.warnings) process.stderr.write(`${warning}\n`)

  let session: AgentSession | undefined
  let unsubscribeTurns: (() => void) | undefined
  let unsubscribeExtensionEvents: (() => void) | undefined
  let onSigint: (() => void) | undefined

  try {
    const providerHeaderState = createMutableProviderHeaders(
      baseUrl,
      resolvedSessionManager.header.id
    )
    const providerConfig = {
      baseUrl,
      apiKey,
      headers: providerHeaderState.headers
    }
    const provider = openaiCompatibleProvider(providerConfig)
    const models = createModels([provider])
    const model: Model = openaiCompatibleModel(modelId, providerConfig, { contextWindow })
    const maxTurns = args.maxTurns
    let turnCount = 0
    let maxTurnsStopped = false
    const resetMaxTurns = (): void => {
      turnCount = 0
      maxTurnsStopped = false
    }

    // 只在 cli 层组合 beforeToolCall（护栏 + 扩展拦截），不改 agent 循环
    const beforeToolCall =
      maxTurns !== undefined || extensionRunner
        ? async (ctx: BeforeToolCallContext) => {
            if (maxTurns !== undefined && turnCount > maxTurns) {
              maxTurnsStopped = true
              return {
                block: true,
                terminate: true,
                reason: `已达到最大工具轮数上限（--max-turns ${maxTurns}），工具未执行。请缩小任务范围或分步执行。`
              }
            }
            if (extensionRunner) {
              const blocked = await extensionRunner.runBeforeToolCall({
                toolCallId: ctx.toolCall.id,
                toolName: ctx.toolCall.name,
                args: ctx.args
              })
              if (blocked) return blocked
            }
            return undefined
          }
        : undefined

    const coreTools = createTools(cwd)
    const optionalTools = createOptionalTools(cwd, { todoStore })
    const extensionTools = extensionRunner?.getTools() ?? []
    const toolMap = new Map<string, AgentTool>()
    for (const tool of [...coreTools, ...optionalTools]) toolMap.set(tool.name, tool)
    for (const tool of [...mcpRuntime.tools, ...extensionTools]) {
      if (toolMap.has(tool.name)) {
        process.stderr.write(`Warning: 跳过重名工具 ${tool.name}\n`)
        continue
      }
      toolMap.set(tool.name, tool)
    }
    const allTools = [...toolMap.values()]

    const extraSections: string[] = []
    const skillIndex = renderSkillIndex(skillIndexEntries(skills))
    if (skillIndex !== '') extraSections.push(skillIndex)
    const systemPrompt = buildSystemPrompt({
      cwd,
      tools: allTools,
      contextFiles: loadContextFiles(cwd),
      ...(extraSections.length > 0 ? { extraSections } : {})
    })

    const agentOptions: NonNullable<ConstructorParameters<typeof AgentSession>[0]['agentOptions']> =
      {}
    if (beforeToolCall) agentOptions.beforeToolCall = beforeToolCall
    if (extensionRunner?.hasAfterToolHandlers()) {
      agentOptions.afterToolCall = async (ctx) =>
        extensionRunner!.runAfterToolCall({
          toolCallId: ctx.toolCall.id,
          toolName: ctx.toolCall.name,
          args: ctx.args,
          result: ctx.result,
          isError: ctx.isError
        })
    }
    if (extensionRunner?.hasContextHandlers()) {
      agentOptions.transformContext = async (messages, signal) =>
        extensionRunner!.runContext(messages, signal)
    }

    const finalSessionManager = existingSessionManager ?? SessionManager.create(cwd)
    resolvedSessionManager = finalSessionManager
    for (const pending of pendingCustomEntries.splice(0)) {
      finalSessionManager.appendCustom(pending.customType, pending.data)
    }
    finalSessionReady = true
    const sessionInstance = new AgentSession({
      cwd,
      model,
      streamFn: (streamModel, context, options) => {
        providerHeaderState.setSessionId(
          sessionRef?.sessionManager.header.id ?? finalSessionManager.header.id
        )
        return models.stream(
          streamModel,
          context,
          applyDefaultReasoningEffort(options, reasoningEffort)
        )
      },
      sessionManager: finalSessionManager,
      tools: allTools,
      systemPrompt,
      promptSections: () => extensionRunner?.getAppendedSystemPrompt() ?? [],
      ...(Object.keys(agentOptions).length > 0 ? { agentOptions } : {})
    })
    session = sessionInstance
    sessionRef = sessionInstance

    unsubscribeTurns = sessionInstance.subscribe((event) => {
      if (event.type === 'turn_start') turnCount += 1
    })
    unsubscribeExtensionEvents = extensionRunner
      ? sessionInstance.subscribe((event) => {
          if (event.type === 'turn_end') {
            return extensionRunner!.emitTurnEnd({
              message: event.message,
              toolResults: event.toolResults
            })
          }
          if (event.type === 'agent_end') {
            return extensionRunner!.emitAgentEnd({ messages: event.messages })
          }
          return undefined
        })
      : undefined
    const emitSessionStart = async (): Promise<void> => {
      if (extensionRunner) {
        await extensionRunner.emitSessionStart({
          sessionId: sessionInstance.sessionManager.header.id
        })
      }
    }

    let interrupted = false
    onSigint = (): void => {
      if (interrupted) {
        // 第二次 Ctrl+C：知情逃生舱，强制结束
        for (const client of mcpRuntime.clients) client.killSync()
        process.exit(130)
      }
      interrupted = true
      process.stderr.write(
        '\n收到 Ctrl+C，正在优雅停止当前模型流与子进程…（再按一次 Ctrl+C 强制退出）\n'
      )
      sessionInstance.abort()
    }
    process.on('SIGINT', onSigint)

    if (wantsInteractive) {
      const interactiveResult = await runInteractiveMode(sessionInstance, {
        ...(resolvedPrompt !== undefined ? { initialPrompt: resolvedPrompt } : {}),
        ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
        extensionRunner,
        skills,
        mode: args.mode,
        thinking: args.thinking,
        showTools: args.showTools,
        markdown: markdownEnabled,
        mcpLogs: () => [...mcpLogLines],
        onBeforeFallback: emitSessionStart,
        onNewPrompt: resetMaxTurns,
        onControllerReady: async (controller) => {
          refreshExtensionsUi = () => controller.refreshExtensions()
          extensionRunner?.setConfirmHandler((title, detail) => controller.confirm(title, detail))
          await emitSessionStart()
        }
      })
      if (interrupted) return 130
      if (maxTurnsStopped) {
        process.stderr.write(
          `\n已达到 --max-turns 上限（${maxTurns} 个工具轮次），已安全停止自动继续（非报错）。可缩小任务范围或拆分步骤续跑。\n`
        )
        return 2
      }
      return interactiveResult.exitCode
    }

    await emitSessionStart()
    const result = await runPrintMode(sessionInstance, {
      mode: args.mode,
      prompt: resolvedPrompt!,
      thinking: args.thinking,
      showTools: args.showTools
    })
    if (interrupted) return 130
    if (maxTurnsStopped) {
      process.stderr.write(
        `\n已达到 --max-turns 上限（${maxTurns} 个工具轮次），已安全停止自动继续（非报错）。可缩小任务范围或拆分步骤续跑。\n`
      )
      return 2
    }
    return result.exitCode
  } finally {
    refreshExtensionsUi = undefined
    extensionRunner?.setConfirmHandler(undefined)
    if (unsubscribeExtensionEvents) unsubscribeExtensionEvents()
    if (onSigint) process.off('SIGINT', onSigint)
    if (unsubscribeTurns) unsubscribeTurns()
    if (session) {
      session.abort()
      await Promise.race([
        session.waitForIdle().catch(() => {}),
        new Promise<void>((finish) => setTimeout(finish, 2000))
      ])
      session.dispose()
    }
    await Promise.all(mcpRuntime.clients.map((client) => client.close().catch(() => {})))
  }
}

if (import.meta.main) {
  const exitCode = await main().catch((error: unknown) => {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  })
  process.exit(exitCode)
}

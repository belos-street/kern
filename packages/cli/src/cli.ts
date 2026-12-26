#!/usr/bin/env bun
/**
 * Kern CLI（最小 harness）：print / JSON 非交互模式、React Ink 交互 TUI 模式、扩展加载与本地模型查询。
 * 用法：kern -p "prompt" | kern --json "prompt" | kern -tui | kern --list-models --base-url http://localhost:1234/v1
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { createModels, openaiCompatibleModel, openaiCompatibleProvider } from '@kern/ai'
import type { Model, ReasoningEffort } from '@kern/ai'
import type { BeforeToolCallContext } from '@kern/agent'
import { mountStartupPicker } from '@kern/tui'
import { AgentSession } from './agent-session.ts'
import { loadEnvFiles } from './env.ts'
import { discoverExtensionFiles, loadExtensionRunner } from './extensions/loader.ts'
import type { ExtensionRunner } from './extensions/runner.ts'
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
import { createTools } from './tools/index.ts'

const DEFAULT_CONTEXT_WINDOW = 128_000

interface CliArgs {
  mode: OutputMode
  prompt?: string
  cwd?: string
  session?: string
  model?: string
  baseUrl?: string
  apiKey?: string
  noApiKey: boolean
  listModels: boolean
  thinking: boolean
  showTools: boolean
  interactive: boolean
  local: boolean
  choose: boolean
  reasoningEffort?: ReasoningEffort
  extensions: string[]
  maxTurns?: number
  contextWindow?: number
  version: boolean
  help: boolean
  /** 用户显式传了 --json 或 --mode 时置 true，避免后面的 -p 把输出模式覆盖回 text */
  modeExplicit?: boolean
}

const HELP_TEXT = `Kern — a minimal PI-style coding agent

Usage:
  kern -p "<prompt>"            Run one prompt and print the final text
  kern --json "<prompt>"        Run one prompt and print agent events as JSONL
  kern -tui                     Interactive TUI mode (aliases: -i, --interactive, --tui; also default in a TTY)
  kern -tui --choose            Startup picker: choose model and reasoning effort with a radio list
  kern --list-models            List models served by the OpenAI-compatible endpoint
  kern -v                       Show Kern version

Options:
  -i, --interactive, -tui, --tui
                            Interactive TUI mode (React Ink): thinking blocks, tool cards, status footer
  -p, --print               Print mode (default when prompt given; does not override explicit --json/--mode)
  --json                    JSON event stream mode
  --mode <text|json>        Select output mode
  --thinking                Stream thinking content in dim gray (text mode only)
  --reasoning-effort <level>
                            Model reasoning effort: off | low | medium | high | xhigh
                            (off disables model thinking; unset keeps provider/model default)
  --local                   Use local LM Studio defaults ($LOCAL_BASE_URL/$LOCAL_MODEL or
                            http://127.0.0.1:1234/v1 + qwen/qwen4-35b-a3b, no cloud OPENAI_API_KEY)
  --choose                  Interactive startup picker (radio list) to choose model and reasoning
                            effort before entering TUI; requires TTY; cannot combine with -p/--json
  --show-tools              Print tool call summaries to stderr (text mode only)
  --max-turns <n>           Max tool-execution turns before stopping cleanly (exit code 2; default: unlimited)
                            Use for dogfooding runs to prevent runaway loops.
  --model <id>              Model id (default: $KERN_MODEL -> $DEFAULT_MODEL -> gpt-4o-mini)
  --base-url <url>          OpenAI-compatible base URL, include /v1 for local servers
                            (default: $KERN_BASE_URL -> $OPENAI_BASE_URL)
  --api-key <key>           API key (default: $KERN_API_KEY -> $OPENAI_API_KEY)
  --no-api-key              Do not send Authorization header (for localhost models)
  --context-window <tokens> Override model context window used by TUI/context stats (default: auto-detect
                            LM Studio loaded context on localhost, else built-in model preset, else 128000)
  --list-models             Query GET {base-url}/models and exit
  --cwd <dir>               Working directory (default: current directory)
  --session <file>          Resume an existing session JSONL file
  --extension <path>        Load an extension module (repeatable; .kern/extensions/*.ts auto-loaded)
  -v, --version             Show Kern version
  -h, --help                Show this help

Environment:
  .env / .env.local         Loaded automatically (shell env vars take precedence)
  OPENAI_API_KEY / KERN_API_KEY
  OPENAI_BASE_URL / KERN_BASE_URL
  KERN_MODEL / DEFAULT_MODEL
  KERN_CONTEXT_WINDOW       Override model context window (tokens; --context-window takes precedence)
  KERN_REASONING_EFFORT     Model reasoning effort (--reasoning-effort takes precedence)
  LOCAL_MODEL / LOCAL_BASE_URL  Defaults used by --local
  KERN_SESSION_DIR          Override ~/.kern/sessions

Examples:
  # DeepSeek（用 .env 里的 DEFAULT_MODEL）
  bun run cli -p "用一句话介绍当前目录"

  # 本地 LM Studio（默认 http://127.0.0.1:1234/v1）
  bun run cli --base-url http://127.0.0.1:1234/v1 --model qwen/qwen4-35b-a3b --no-api-key -p "你好"

  # 本地模型 + 流式看思考过程与工具调用摘要
  bun run cli --base-url http://127.0.0.1:1234/v1 --model qwen/qwen4-35b-a3b --no-api-key --thinking --show-tools -p "你好"

  # 本地模型 + React Ink 交互 TUI（思考折叠、工具卡片、Token/缓存/上下文/扩展状态栏）
  bun run cli -i --base-url http://127.0.0.1:1234/v1 --model qwen/qwen4-35b-a3b --no-api-key

  # 本地 Ollama（OpenAI 兼容端点是 /v1）
  bun run cli --base-url http://127.0.0.1:11434/v1 --model llama3 --no-api-key -p "你好"
`

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    mode: 'text',
    noApiKey: false,
    listModels: false,
    thinking: false,
    showTools: false,
    interactive: false,
    local: false,
    choose: false,
    extensions: [],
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
        if (!args.modeExplicit) args.mode = 'text'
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
  const headers: Record<string, string> = { Accept: 'application/json' }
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
      `Error: ${error instanceof Error ? error.message : String(error)}\n\n${HELP_TEXT}`
    )
    return 1
  }

  if (args.help) {
    process.stdout.write(HELP_TEXT)
    return 0
  }
  if (args.version) {
    process.stdout.write(`kern ${readCliVersion()}\n`)
    return 0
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

  const wantsInteractive =
    args.interactive || args.choose || (!args.prompt && process.stdin.isTTY && process.stdout.isTTY)
  if (!args.prompt && !args.listModels && !wantsInteractive) {
    process.stderr.write(`${HELP_TEXT}`)
    return 1
  }

  const connectionEnv = {
    KERN_MODEL: process.env.KERN_MODEL,
    DEFAULT_MODEL: process.env.DEFAULT_MODEL,
    KERN_BASE_URL: process.env.KERN_BASE_URL,
    OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
    KERN_API_KEY: process.env.KERN_API_KEY,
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

  const sessionManager = args.session ? SessionManager.open(resolve(args.session)) : undefined
  const cwd = args.cwd
    ? resolve(args.cwd)
    : sessionManager
      ? sessionManager.header.cwd
      : process.cwd()
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
    process.stderr.write(
      `Error: 工作目录不存在或不是目录: ${cwd}\n请先用 mkdir -p 创建该目录，或用 --cwd 指定一个已存在的目录。\n`
    )
    return 1
  }
  const resolvedSessionManager = sessionManager ?? SessionManager.create(cwd)

  const extensionFiles = [...discoverExtensionFiles(cwd), ...args.extensions]
  let extensionRunner: ExtensionRunner | null = null
  let refreshExtensionsUi: (() => void) | undefined
  if (extensionFiles.length > 0) {
    try {
      extensionRunner = await loadExtensionRunner(extensionFiles, {
        onChange: () => refreshExtensionsUi?.()
      })
    } catch (error) {
      process.stderr.write(
        `Error: 扩展加载失败: ${error instanceof Error ? error.message : String(error)}\n`
      )
      return 1
    }
  }

  const providerConfig = { baseUrl, apiKey }
  const provider = openaiCompatibleProvider(providerConfig)
  const models = createModels([provider])
  const model: Model = openaiCompatibleModel(modelId, providerConfig, { contextWindow })
  const maxTurns = args.maxTurns
  let turnCount = 0
  let maxTurnsStopped = false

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

  const session = new AgentSession({
    cwd,
    model,
    streamFn: (streamModel, context, options) =>
      models.stream(
        streamModel,
        context,
        reasoningEffort === undefined ? options : { ...options, reasoningEffort }
      ),
    sessionManager: resolvedSessionManager,
    tools: extensionRunner ? [...createTools(cwd), ...extensionRunner.getTools()] : undefined,
    agentOptions: beforeToolCall ? { beforeToolCall } : undefined
  })

  const unsubscribeTurns = session.subscribe((event) => {
    if (event.type === 'turn_start') turnCount += 1
  })

  let interrupted = false
  const onSigint = (): void => {
    if (interrupted) {
      // 第二次 Ctrl+C：知情逃生舱，强制结束
      process.exit(130)
    }
    interrupted = true
    process.stderr.write(
      '\n收到 Ctrl+C，正在优雅停止当前模型流与子进程…（再按一次 Ctrl+C 强制退出）\n'
    )
    session.abort()
  }
  process.on('SIGINT', onSigint)

  try {
    if (wantsInteractive) {
      const interactiveResult = await runInteractiveMode(session, {
        ...(args.prompt !== undefined ? { initialPrompt: args.prompt } : {}),
        ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
        extensionRunner,
        onControllerReady: (controller) => {
          refreshExtensionsUi = () => controller.refreshExtensions()
        }
      })
      return interrupted ? 130 : interactiveResult.exitCode
    }

    const result = await runPrintMode(session, {
      mode: args.mode,
      prompt: args.prompt!,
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
    process.off('SIGINT', onSigint)
    unsubscribeTurns()
    session.dispose()
  }
}

if (import.meta.main) {
  const exitCode = await main().catch((error: unknown) => {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  })
  process.exit(exitCode)
}

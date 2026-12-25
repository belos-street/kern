#!/usr/bin/env bun
/**
 * Kern CLI（最小 harness）：目前只提供非交互的 print / JSON 模式与本地模型查询。
 * 用法：kern -p "prompt" | kern --json "prompt" | kern --list-models --base-url http://localhost:1234/v1
 */

import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { createModels, openaiCompatibleModel, openaiCompatibleProvider } from '@kern/ai'
import type { Model } from '@kern/ai'
import { AgentSession } from './agent-session.ts'
import { loadEnvFiles } from './env.ts'
import { runPrintMode, type OutputMode } from './print-mode.ts'
import { SessionManager } from './session-manager.ts'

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
  help: boolean
  /** 用户显式传了 --json 或 --mode 时置 true，避免后面的 -p 把输出模式覆盖回 text */
  modeExplicit?: boolean
}

const HELP_TEXT = `Kern — a minimal PI-style coding agent

Usage:
  kern -p "<prompt>"            Run one prompt and print the final text
  kern --json "<prompt>"        Run one prompt and print agent events as JSONL
  kern --list-models            List models served by the OpenAI-compatible endpoint

Options:
  -p, --print               Print mode (default; does not override explicit --json/--mode)
  --json                    JSON event stream mode
  --mode <text|json>        Select output mode
  --thinking                Stream thinking content in dim gray (text mode only)
  --show-tools              Print tool call summaries to stderr (text mode only)
  --model <id>              Model id (default: $KERN_MODEL -> $DEFAULT_MODEL -> gpt-4o-mini)
  --base-url <url>          OpenAI-compatible base URL, include /v1 for local servers
                            (default: $KERN_BASE_URL -> $OPENAI_BASE_URL)
  --api-key <key>           API key (default: $KERN_API_KEY -> $OPENAI_API_KEY)
  --no-api-key              Do not send Authorization header (for localhost models)
  --list-models             Query GET {base-url}/models and exit
  --cwd <dir>               Working directory (default: current directory)
  --session <file>          Resume an existing session JSONL file
  -h, --help                Show this help

Environment:
  .env / .env.local         Loaded automatically (shell env vars take precedence)
  OPENAI_API_KEY / KERN_API_KEY
  OPENAI_BASE_URL / KERN_BASE_URL
  KERN_MODEL / DEFAULT_MODEL
  KERN_SESSION_DIR          Override ~/.kern/sessions

Examples:
  # DeepSeek（用 .env 里的 DEFAULT_MODEL）
  bun run cli -p "用一句话介绍当前目录"

  # 本地 LM Studio（默认 http://127.0.0.1:1234/v1）
  bun run cli --base-url http://127.0.0.1:1234/v1 --model qwen/qwen4-35b-a3b --no-api-key -p "你好"

  # 本地模型 + 流式看思考过程与工具调用摘要
  bun run cli --base-url http://127.0.0.1:1234/v1 --model qwen/qwen4-35b-a3b --no-api-key --thinking --show-tools -p "你好"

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
      case '-p':
      case '--print':
        if (!args.modeExplicit) args.mode = 'text'
        break
      case '--json':
        args.mode = 'json'
        args.modeExplicit = true
        break
      case '--thinking':
        args.thinking = true
        break
      case '--show-tools':
        args.showTools = true
        break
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
  if (!args.prompt && !args.listModels) {
    process.stderr.write(`${HELP_TEXT}`)
    return 1
  }

  const modelId = args.model ?? process.env.KERN_MODEL ?? process.env.DEFAULT_MODEL ?? 'gpt-4o-mini'
  const baseUrl =
    args.baseUrl ??
    process.env.KERN_BASE_URL ??
    process.env.OPENAI_BASE_URL ??
    'https://api.openai.com/v1'
  // 传空字符串可阻断 openai-compatible 内部对 OPENAI_API_KEY 的兜底读取。
  const apiKey = args.noApiKey
    ? ''
    : (args.apiKey ?? process.env.KERN_API_KEY ?? process.env.OPENAI_API_KEY ?? '')

  if (args.listModels) {
    return listModels(baseUrl, apiKey)
  }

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

  const providerConfig = { baseUrl, apiKey }
  const provider = openaiCompatibleProvider(providerConfig)
  const models = createModels([provider])
  const model: Model = openaiCompatibleModel(modelId, providerConfig)
  const session = new AgentSession({
    cwd,
    model,
    streamFn: (streamModel, context, options) => models.stream(streamModel, context, options),
    sessionManager: resolvedSessionManager
  })

  try {
    const result = await runPrintMode(session, {
      mode: args.mode,
      prompt: args.prompt!,
      thinking: args.thinking,
      showTools: args.showTools
    })
    return result.exitCode
  } finally {
    session.dispose()
  }
}

if (import.meta.main) {
  const exitCode = await main().catch((error: unknown) => {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  })
  process.exitCode = exitCode
}

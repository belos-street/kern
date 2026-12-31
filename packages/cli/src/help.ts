export const HELP_TEXT = `Kern — a minimal PI-style coding agent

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
  --no-markdown             Disable TUI Markdown rendering (KERN_MARKDOWN=0 also works)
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
  -c, --continue            Resume the most recent session for the current directory
  --extension <path>        Load an extension module (repeatable)
  --trust-project-extensions
                            Auto-load <cwd>/.kern/extensions/*.ts (off by default; trusted repos only)
  -v, --version             Show Kern version
  -h, --help                Show this help

Environment:
  .env / .env.local         Loaded automatically (shell env vars take precedence)
  OPENAI_API_KEY / OPENCODE_API_KEY / KERN_API_KEY
  KERN_DISABLE_ENV_FILES=1  Skip loading .env / .env.local (tests / isolated runs)
  OPENAI_BASE_URL / KERN_BASE_URL
  KERN_MODEL / DEFAULT_MODEL
  KERN_CONTEXT_WINDOW       Override model context window (tokens; --context-window takes precedence)
  KERN_REASONING_EFFORT     Model reasoning effort (--reasoning-effort takes precedence)
  KERN_MARKDOWN=0           Disable TUI Markdown rendering (same as --no-markdown)
  LOCAL_MODEL / LOCAL_BASE_URL  Defaults used by --local
  KERN_SESSION_DIR          Override ~/.kern/sessions

Config files & default tools:
  .kern/mcp.json            Optional stdio MCP servers (explicit whitelist; failures warn and skip)
  .kern/skills/ / .agents/skills/   SKILL.md discovery; use /skill:<name> [args] in TUI or -p
  .kern/extensions/         Opt-in project extensions (needs --trust-project-extensions)
  Default tools             read / write / edit / bash / glob / ls / grep / web_fetch / todo_write (+ MCP / extension tools)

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

export interface ColorStream {
  isTTY?: boolean
}

const RESET = '\x1b[0m'

const TITLE_COLOR = '\x1b[1;96m'
const SECTION_COLOR = '\x1b[1;36m'
const COMMENT_COLOR = '\x1b[2m'
const FLAG_COLOR = '\x1b[32m'
const PLACEHOLDER_COLOR = '\x1b[33m'
const VAR_COLOR = '\x1b[35m'

const TITLE_LINE = 'Kern — a minimal PI-style coding agent'
const SECTION_TITLES = new Set(['Usage:', 'Options:', 'Environment:', 'Examples:'])

interface TokenRule {
  pattern: RegExp
  color: string
}

interface Span {
  start: number
  end: number
  color: string
}

const FLAG_RULE: TokenRule = { pattern: /(?<![\w-])--?[A-Za-z][\w-]*/g, color: FLAG_COLOR }
const PLACEHOLDER_RULE: TokenRule = { pattern: /<[^>\n]+>/g, color: PLACEHOLDER_COLOR }
const ENV_VAR_RULE: TokenRule = { pattern: /\$[A-Z][A-Z0-9_]*/g, color: VAR_COLOR }
const BARE_ENV_VAR_RULE: TokenRule = { pattern: /\b[A-Z][A-Z0-9_]{2,}\b/g, color: VAR_COLOR }

const TOKEN_RULES: TokenRule[] = [FLAG_RULE, PLACEHOLDER_RULE, ENV_VAR_RULE, BARE_ENV_VAR_RULE]
const DEFAULT_RULES: TokenRule[] = [FLAG_RULE, PLACEHOLDER_RULE, ENV_VAR_RULE]

function collectSpans(line: string, rules: TokenRule[]): Span[] {
  const spans: Span[] = []
  for (const rule of rules) {
    for (const match of line.matchAll(rule.pattern)) {
      const text = match[0]
      const start = match.index ?? 0
      if (text.length === 0) continue
      spans.push({ start, end: start + text.length, color: rule.color })
    }
  }
  return spans
}

function paint(line: string, rules: TokenRule[]): string {
  const spans = collectSpans(line, rules).sort((a, b) => a.start - b.start || b.end - a.end)
  let out = ''
  let cursor = 0
  for (const span of spans) {
    if (span.start < cursor) continue
    out += line.slice(cursor, span.start) + span.color + line.slice(span.start, span.end) + RESET
    cursor = span.end
  }
  return out + line.slice(cursor)
}

export function shouldUseColor(
  stream: ColorStream,
  env: Record<string, string | undefined> = process.env
): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '') return env.FORCE_COLOR !== '0'
  if (env.TERM === 'dumb') return false
  return stream.isTTY === true
}

export function renderHelp(useColor: boolean): string {
  if (!useColor) return HELP_TEXT

  const lines = HELP_TEXT.split('\n')
  const out: string[] = []
  let inEnvironment = false

  for (const [index, line] of lines.entries()) {
    if (index === 0 && line === TITLE_LINE) {
      out.push(TITLE_COLOR + line + RESET)
      inEnvironment = false
      continue
    }

    if (SECTION_TITLES.has(line.trim())) {
      out.push(SECTION_COLOR + line.trim() + RESET)
      inEnvironment = line.trim() === 'Environment:'
      continue
    }

    if (line.trimStart().startsWith('#')) {
      const trimmed = line.trimStart()
      out.push(line.slice(0, line.length - trimmed.length) + COMMENT_COLOR + trimmed + RESET)
      inEnvironment = false
      continue
    }

    const rules = inEnvironment ? TOKEN_RULES : DEFAULT_RULES
    out.push(paint(line, rules))
  }

  return out.join('\n')
}

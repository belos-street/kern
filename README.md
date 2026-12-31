# Kern — 极简版 PI 架构的 Coding Agent

> 按 [PI（earendil-works/pi）](https://github.com/earendil-works/pi) 的分层架构与事件契约重建的极简实现：**`ai` → `agent` → `cli`** 三层单向依赖，帮助逐个文件对照学习 PI 的设计。
>
> 状态：Kern 1.0 功能已实现（415 条测试）。包含三层内核、`React Ink` 交互 TUI（含最小 Markdown 渲染与确认浮层）、扩展 hooks（事件聚合 / `appendEntry` / `appendSystemPrompt` / `confirm` / `protect-env` 示例）、`@kern/tools` 可选工具（glob / ls / grep / web_fetch / todo_write）、Skills 发现与 `/skill:`、极简 stdio MCP 客户端、上下文压缩与会话分支（`/compact` `/fork` `/branch` `/tree`）、`--continue` 会话续跑与向上查找 `AGENTS.md`、本地模型与思考流支持、`--max-turns` / `SIGINT` 自举安全护栏，以及端到端能力评测集 KernBench（`evals/`）。
> 旧 v0.1 钩子/插件草案归档在分支 `archive/v0.1-draft`（已推送远端）。
>
> 🐶 **项目特色开发模式**：最基础的核心层（`ai` 协议、`agent` 循环、`cli` 会话与工具）先打底夯实；**后续添砖加瓦的功能（TUI、事件归约、扩展插件等）采用 dogfooding（自举）方式实现——用 Kern 自己驱动本地模型来写 Kern 的新代码，完成后调用强模型进行 review 并提出修改，形成自改进闭环**（执行方案见 [docs/upgrade/tui.md](docs/upgrade/tui.md) 第八节「Dogfooding 自改进执行计划」）。
>
> 📖 新手入门教程：[docs/teaching/index.html](docs/teaching/index.html)（浏览器直接打开的离线 HTML） · 🚀 升级路线：[docs/upgrade/README.md](docs/upgrade/README.md) · 📦 1.0 范围与进度：[docs/upgrade/release-1.0.md](docs/upgrade/release-1.0.md) · 🧪 能力评测：[docs/evals.md](docs/evals.md) · 🤖 AI 协作入口：[AGENTS.md](AGENTS.md)

## 架构

![Kern 三层架构与数据流](docs/assets/architecture.svg)

每一层都可以独立使用：`@kern/ai` 只懂模型调用，`@kern/agent` 只懂循环与状态，`@kern/cli` 才是 coding agent 产品层。本仓库已经是一个 **Bun Workspaces monorepo**（根 `package.json` 的 `"workspaces": ["packages/*"]`），后续 TUI、可选工具包、MCP / 审批插件等专用组件都可以作为新的 workspace 包加入而不污染现有包（拆分原则见 [docs/upgrade/README.md](docs/upgrade/README.md)）。

## 包与关键文件

| 包 | 文件 | 职责 |
| --- | --- | --- |
| `@kern/ai` | `src/types.ts` | `Message` / `Tool` / `Model` / `AssistantMessageEvent` 协议 |
| | `src/event-stream.ts` | `EventStream`（`AsyncIterable` + `result()`）与 `AssistantMessageEventStream` |
| | `src/models.ts` | `Provider` 注册表、`Models.stream` / `complete` |
| | `src/validation.ts` | 工具参数 JSON Schema 子集校验（type / properties / required / items / enum） |
| | `src/providers/openai-compatible.ts` | `/chat/completions` SSE → 归一化事件（文本、thinking、工具调用、usage、abort） |
| | `src/providers/faux.ts` | 脚本化测试 Provider |
| `@kern/agent` | `src/types.ts` | `AgentMessage`、`AgentTool`、`AgentEvent`、`AgentLoopConfig`、hooks |
| | `src/agent-loop.ts` | `runAgentLoop` / `runAgentLoopContinue`：turn 循环、队列、流式响应事件转换 |
| | `src/tool-execution.ts` | 内部工具执行子系统：并行/串行调度、参数校验、before/after 钩子、截断回退 |
| | `src/agent.ts` | `Agent`：状态、`subscribe`、`prompt` / `continue` / `steer` / `followUp` / `abort` |
| `@kern/cli` | `src/session-manager.ts` | JSONL v2 + `id/parentId` 会话树：message / compaction / custom / opaque unknown、恢复、fork、list |
| | `src/compaction.ts` | 压缩摘要纯函数：token 粗估、transcript 渲染（预算/截断）、摘要消息与 prompt |
| | `src/tools/*` | `read` / `write` / `edit` / `bash` 核心工具 + `extended.ts` 组合可选工具 |
| | `src/system-prompt.ts` | 基础规则 + 工具清单 + cwd + 向上查找的 `AGENTS.md` + 扩展/Skills/todo 额外区段 |
| | `src/agent-session.ts` | `AgentSession`：Agent + 持久化 + 工具 + prompt |
| | `src/print-mode.ts` | print（文本，支持 `--thinking` / `--show-tools`）与 JSON 输出 |
| | `src/interactive/{adapter,stats-provider,controller}.ts` | 事件归约、Token/缓存/上下文统计与纯 TS 交互控制器（含 `confirm` 与 `/skill:`） |
| | `src/modes/interactive-mode.ts` | 交互模式入口（TTY 挂载 Ink，非 TTY 自动回落 print） |
| | `src/extensions/{types,runner,loader}.ts` | 扩展 API / 事件 hooks 聚合 / 工具与 prompt 扩展 / 加载器 |
| | `src/skills.ts`、`src/skills-format.ts` | 项目 Skills 发现与 `/skill:` 纯函数展开 |
| | `src/mcp.ts`、`src/todo-store.ts` | `.kern/mcp.json` 运行时加载与 MCP 工具接入；session todo custom entry 读写 |
| | `src/cli.ts` | 命令行入口与参数解析 |
| | `src/env.ts` | 零依赖 `.env` / `.env.local` 加载（不覆盖 shell 环境变量） |
| `@kern/tools` | `src/{glob,ls,grep,web-fetch,html-to-text,todo}.ts` | 可选工具包：glob / ls / grep / web_fetch / todo_write，零运行时依赖，仅 type import `@kern/agent` |
| `@kern/mcp` | `src/{client,adapter,types}.ts` | 极简 stdio JSON-RPC MCP 客户端与 `AgentTool` 适配，零运行时依赖 |
| `@kern/tui`（React Ink 视图包） | `src/components/{app,chat-view,markdown-text,confirm-panel,editor-input,spinner,status-footer,thinking-block}.tsx`、`src/state/{editor-input-reducer,markdown}.ts` | 纯 props 驱动的视图组件、Markdown 解析渲染与输入归约；只有本包依赖 `ink` / `react` |

更细的契约、事件顺序与设计取舍见 [docs/architecture.md](docs/architecture.md)。

## 扩展、Skills、MCP 与可选工具

- **扩展 hooks**：通过 `--extension <path>`（或 `--trust-project-extensions` 加载 `.kern/extensions/`）加载扩展；支持 `registerTool`、`on('before_tool_call' | 'after_tool_call' | 'context' | 'session_start' | 'turn_end' | 'agent_end')`、`appendEntry`、`appendSystemPrompt`、`confirm`、`setStatus`。示例：`examples/extensions/protect-env.ts`（启发式拦截 `.env` / `.env.*` 写编辑与含 `.env` 文件名的 bash token，非安全边界）。
- **Skills**：扫描 `<cwd>/.kern/skills/*/SKILL.md` 与 `<cwd>/.agents/skills/*/SKILL.md`，只把 name/description/路径注入 system prompt；`/skill:<name> [args]`（TUI 或 `-p`）把 SKILL.md 全文展开为一条 user message。
- **MCP**：在 `<cwd>/.kern/mcp.json` 写 `{ "servers": { "name": { "command": "...", "args": [...], "env": {...} } } }`，启动时通过 stdio JSON-RPC 加载 `tools/list` 并适配为普通 `AgentTool`；`tools/call` 结果回填模型，退出时清理子进程；单个 server 失败只告警跳过。
- **可选工具**：CLI 默认启用 `@kern/tools` 的 `glob` / `ls` / `grep` / `web_fetch` / `todo_write`；`todo_write` 写入会话 `custom` entry（`todo`）并在恢复时注入 system prompt。
- **TUI**：assistant 文本用最小 Markdown 子集渲染（标题/粗体/斜体/行内代码/代码块/列表），可用 `--no-markdown` 或 `KERN_MARKDOWN=0` 关闭；扩展 `confirm` 显示确认浮层（Enter/Y 允许，Esc/N 拒绝，Ctrl+C 中断；`-p` / `--json` 未绑定时返回 false 并告警）。

## SDK 用法

```ts
import { AgentSession, SessionManager } from '@kern/cli'
import { createModels, openaiCompatibleModel, openaiCompatibleProvider } from '@kern/ai'

const config = { baseUrl: 'http://127.0.0.1:1234/v1', apiKey: '' }
const provider = openaiCompatibleProvider(config)
const models = createModels([provider])
const model = openaiCompatibleModel('qwen/qwen4-35b-a3b', config)
const session = new AgentSession({
  cwd: process.cwd(),
  model,
  streamFn: (m, ctx, options) => models.stream(m, ctx, options),
  sessionManager: SessionManager.inMemory(process.cwd())
})
await session.prompt('你好')
console.log(session.messages)
session.dispose()
```

> SDK 使用前提：当前六个 workspace 包均为 `private`（不发布 npm），仓库内脚本通过 `tsconfig.json` 的 `paths` 解析 `@kern/*`；在仓库外独立目录使用时，需要自行配置等价的 `paths` / link，或在 monorepo 内运行。

## 快速开始

需要 [Bun](https://bun.sh)（仓库开发与测试都在 Bun 1.4 上验证）。

### 方式 A：配置文件 `.env`（推荐放仓库根目录）

```bash
bun install

# 新建 .env（已被 .gitignore 忽略，不会提交）
cat > .env <<'EOF'
OPENAI_API_KEY=sk-你的密钥
OPENAI_BASE_URL=https://api.deepseek.com
DEFAULT_MODEL=deepseek-flash
EOF

bun run cli -p "用一句话介绍当前目录"
bun run cli --json -p "读取 package.json 并总结"
bun run cli --session ~/.kern/sessions/<encoded-cwd>/<file>.jsonl -p "继续"
```

### 方式 B：本地 localhost 模型（LM Studio / Ollama）

本地服务通常实现 OpenAI-compatible 接口，直接指定 `--base-url`（带 `/v1`）和 `--model`，并加 `--no-api-key`（防止把 `.env` 里的云端密钥发给本地端点）：

```bash
# LM Studio（默认端口 1234，先用 --list-models 查模型 id）
bun run cli --list-models --base-url http://127.0.0.1:1234/v1 --no-api-key
bun run cli \
  --base-url http://127.0.0.1:1234/v1 \
  --model qwen/qwen4-35b-a3b \
  --no-api-key \
  -p "用 read 工具读取 README.md 的第一段并总结"

# Ollama（OpenAI 兼容端点在 11434 端口的 /v1 下）
bun run cli \
  --base-url http://127.0.0.1:11434/v1 \
  --model llama3 \
  --no-api-key \
  -p "你好"
```

> 环境变量优先级：shell 环境变量 > `.env.local` > `.env`。模型优先级：`--model` > `KERN_MODEL` > `DEFAULT_MODEL` > `gpt-4o-mini`。也可用 `LOCAL_BASE_URL` / `LOCAL_MODEL` 配合教学示例脚本 `docs/teaching/examples/03-real-tool-agent.ts --local` 快速切换。

### 方式 D：OpenCode Go / 兼容网关（可设为项目默认）

在 `.env` 配置 OpenCode Console API key（`oc_sk_...`）和 Go 端点即可让 Kern 默认走 OpenCode Go：

```dotenv
OPENCODE_API_KEY=oc_sk_...
KERN_BASE_URL=https://opencode.ai/inference/go/openai/v1
KERN_MODEL=deepseek-v4.1-flash
```

- API key 优先级：`--api-key` > `KERN_API_KEY` > `OPENCODE_API_KEY` > `OPENAI_API_KEY`；`--local` 只读 `KERN_API_KEY` 与 `LOCAL_*`，不会误用云端 key。
- CLI 自动发送 `User-Agent: kern/<version>`，对 `opencode.ai` 端点附加稳定的 `x-opencode-session`（取当前会话 header id，`/new` `/fork` 后自动切换到新会话）；`--list-models` 也复用同一 header 构造。
- Go 端点可通过 OpenAI Chat Completions 兼容入口调用 Go 目录里的文本模型（Console 负责协议翻译）；任何 OpenAI-compatible 网关同理。
- 测试/隔离运行时可用 `KERN_DISABLE_ENV_FILES=1` 跳过 `.env` / `.env.local` 自动加载。

### 方式 C：注册全局 `kern` 命令（推荐日常使用）

`packages/cli/package.json` 已声明 `bin.kern`，在仓库根执行一次即可注册到 `~/.bun/bin/kern`：

```bash
cd packages/cli && bun link

kern -v                       # 查看版本号（如 kern 1.0.0）
kern -tui                     # 直接进入交互 TUI（别名：-i / --interactive / --tui；TTY 下直接 kern 也进 TUI）
kern -tui --local             # 一键切本地 LM Studio（默认 qwen/qwen4-35b-a3b，不发送云端 API Key）
kern -tui --choose            # 启动时用 Radio 选择页选模型与思考档位（↑↓ 选择 · Tab 切换分组 · Enter 开始 · Esc 退出）
kern -tui --local --reasoning-effort high   # 指定模型思考档位；off 关闭模型思考
kern -p "用一句话介绍当前目录"  # 文本模式单次任务
kern --session <file> -p "继续"  # 跨多次 CLI 调用延续同一会话
kern --continue -p "继续"      # 恢复当前目录最近一次会话（-c 同义）
```

## CLI

```
kern -p "<prompt>"          文本模式（默认）：流式输出助手文本，错误写到 stderr
kern --json "<prompt>"      JSON 模式：每个 AgentEvent 一行 JSON
```

| 选项 | 说明 |
| --- | --- |
| `-i`, `--interactive`, `-tui`, `--tui` | React Ink 交互 TUI 模式（TTY 下不传 prompt 也会自动进入） |
| `--extension <path>` | 加载扩展文件（可重复指定） |
| `--trust-project-extensions` | 允许自动加载 `<cwd>/.kern/extensions/*.ts`（默认关闭，仅信任的仓库使用；显式 `--extension` 不受影响） |
| `-p`, `--print` | 文本模式（显式指定时优先走文本模式，不被无 prompt 默认 TUI 影响） |
| `--json` / `--mode <text\|json>` | 输出模式（显式 `--json` / `--mode` 优先于 `-p`，不会互相覆盖回 text） |
| `--thinking` | text 模式下流式打印思考过程（TTY 灰色显示，非 TTY 用 `▸ 思考过程` 前缀） |
| `--show-tools` | text 模式下把工具调用与耗时摘要写到 stderr（stdout 保持纯回答文本） |
| `--max-turns <n>` | 工具执行轮数护栏：前 N 轮工具正常执行，第 N+1 轮再请求工具时拦截并安全结束（退出码 `2`），防死循环（默认不限） |
| `--model <id>` | 模型 id，默认 `$KERN_MODEL` → `$DEFAULT_MODEL` → `gpt-4o-mini` |
| `--base-url <url>` | OpenAI-compatible 端点，默认 `$KERN_BASE_URL` / `$OPENAI_BASE_URL` |
| `--api-key <key>` | API Key，默认 `$KERN_API_KEY` / `$OPENAI_API_KEY` |
| `--no-api-key` | 强制不发送 `Authorization` 请求头（本地模型推荐开启） |
| `--local` | 启动时切到本地 LM Studio：读取 `LOCAL_BASE_URL` / `LOCAL_MODEL`（默认 `http://127.0.0.1:1234/v1` / `qwen/qwen4-35b-a3b`），不读取云端 `OPENAI_API_KEY`；显式 `--model` / `--base-url` / `--api-key` 仍可覆盖 |
| `--reasoning-effort <level>` | 启动时设置模型思考强度：`off` / `low` / `medium` / `high` / `xhigh`（`off` 关闭模型思考，未指定保持模型默认；由端点决定是否生效；也可用 `KERN_REASONING_EFFORT`） |
| `--choose` | 启动时进入 Ink Radio 选择页（仅交互 TTY，不能与 `-p` / `--json` / `--list-models` 同用）：模型组可选默认模型 / 本地模型，思考档位组可选 `默认` / `off` / `low` / `medium` / `high` / `xhigh`；`↑↓` 选择、`Tab` 或 `←/→` 切换分组、`Enter` 确认进入 TUI、`Esc` / `Ctrl+C` 取消（不创建会话文件）；`--local --choose` 初始选中本地模型 |
| `--context-window <tokens>` | 覆盖模型上下文窗口（TUI 状态栏与上下文占比用）；默认对 localhost 自动读取 LM Studio `/api/v0/models` 的实际加载上下文，非本地模型查内置表（如 `deepseek-flash` → `1048576`），都读不到回退 `128000`；也可用 `KERN_CONTEXT_WINDOW` |
| `--list-models` | 请求 `GET {base-url}/models` 打印模型 id 后退出（不创建会话文件） |
| `--cwd <dir>` | 工作目录，默认当前目录；启动前校验目录必须存在（不存在直接报错退出，不建会话文件） |
| `--session <file>` | 打开已有会话 JSONL 并恢复上下文（跨多次 `-p` 调用延续多轮对话） |
| `-c`, `--continue` | 恢复当前工作目录最近一次会话（按 mtime；跳过损坏文件并 stderr 提示；无历史时新建并提示；与 `--session` 互斥） |
| `-v`, `--version` | 显示 Kern 版本号 |
| `-h`, `--help` | 帮助（含使用示例）；TTY 下自动着色（标题/分区/参数/占位符/环境变量/注释），支持 `NO_COLOR` 与 `FORCE_COLOR`，非 TTY 保持纯文本 |

会话文件位置：`~/.kern/sessions/<encoded-cwd>/<timestamp>_<session-id>.jsonl`，可用 `KERN_SESSION_DIR` 覆盖根目录。每次不带 `--session` / `--continue` 的 `-p` 都是新会话；多轮对话可在 TUI 内连续输入，或用 `--session <file>` / `--continue` 跨次恢复（`--continue` 取当前 cwd 下 mtime 最新的有效会话，损坏文件会跳过并告警）。

```jsonl
{"type":"session","version":2,"id":"uuid","timestamp":"2026-12-25T06:00:00.000Z","cwd":"/path/to/project"}
{"type":"message","id":"a1b2c3d4","parentId":null,"timestamp":"...","message":{"role":"user","content":[{"type":"text","text":"hi"}],"timestamp":1}}
{"type":"message","id":"e5f6g7h8","parentId":"a1b2c3d4","timestamp":"...","message":{"role":"assistant",...}}
{"type":"compaction","id":"c3d4e5f6","parentId":"e5f6g7h8","timestamp":"...","summary":"...","firstKeptEntryId":"a1b2c3d4","tokensBefore":1234}
```

字段按 PI 的树形协议（`id` / `parentId`）设计。`version: 2` 支持 `message` / `compaction` / `custom` 与未知 opaque entry（兼容读 v1）；旧版 CLI 无法读 v2。`/fork` 复制当前分支到新文件（`parentSession` 记录来源），`/branch` 的 leaf 切换只在内存（退出重开会回到文件末尾），`/compact` 生成摘要并在上下文重建时替代被压缩区间。

**退出码约定**：`0` 正常完成；`1` 模型 / 请求错误；`2` 达到 `--max-turns` 上限安全停止（非报错）；`130` 用户按 `Ctrl+C` 优雅中断（第一次 Ctrl+C 触发 `abort()` 停掉模型流与 bash 子进程并保留已生成会话，再按一次强制退出）。

## 交互 TUI 模式（React Ink）

直接在终端启动（TTY 下不带 `-p` 也会自动进入 TUI；管道/重定向等非 TTY 环境会自动回落到 print 模式，不会误挂载 Ink）：

```bash
# 用 .env 里的云端模型
bun run cli -i

# 用本地 LM Studio 的 Qwen + 挂载一个示例扩展
bun run cli -i \
  --base-url http://127.0.0.1:1234/v1 \
  --model qwen/qwen4-35b-a3b \
  --no-api-key \
  --extension examples/extensions/hello-status.ts
```

界面包含：
- **消息与思考块**：思考内容在生成时默认流式展开、完成后折叠成 `▸ 已思考 Xs · N 字`；工具执行显示为简洁状态卡片（运行中带零依赖 Spinner 动画、成功绿 `✓`、失败红 `✗` + 参数摘要与耗时）。
- **加载动画**：思考 / 回答 / 工具执行中的状态行自带 Spinner 转动动画（`packages/tui/src/components/spinner.tsx`，与输入框动画共用 Ink `useAnimation` 调度器，不引入 chalk / ink-spinner）。
- **输入框聚焦动画与光标**：输入框边框以慢速呼吸脉冲（青蓝色阶，亮/暗终端均可见）提示活跃状态；终端真实光标锚定在输入文本末尾，中文输入法候选框跟随光标，禁用时边框转灰并隐藏光标。长输入保持单行，超出宽度时显示 `…` + 尾部窗口，提交仍发送完整内容。
- **弹窗滚动**：`/tools`、`/plugins`、错误提示等 overlay 面板按终端高度限制可见行数（最多 12 行）并截断超宽行，超出时用 `↑` / `↓` 滚动，提示行显示 `↑↓ 滚动 x-y/n`；按 `Esc` 关闭。
- **模型错误提示**：在线模型连不上、断网或本地模型未启动时，TUI 会在底部弹出「模型请求失败」面板，展示原始错误、模型 id / 端点与排查提示，并清理空的助手占位；已流出的部分内容会保留。
- **双行底部状态栏**：
  - 第 1 行：`↑输入 ↓输出 R缓存读取 CH缓存命中率（无上报显示 CH—） ctx 上下文占比/窗口`，右侧模型名；上下文占比 `>70%` 黄、 `>90%` 红；本地 LM Studio 会自动显示其实际加载的上下文窗口（如 `498779` → `/499k`），`deepseek-flash` 内置为 `1048576`（`/1049k`），也可用 `--context-window` / `KERN_CONTEXT_WINDOW` 覆盖。
  - 第 2 行：`工作目录 (git 分支) · 思考 <档位>（仅显式设置 --reasoning-effort / KERN_REASONING_EFFORT 时显示） · 扩展 N 个 · 各扩展自报状态文本`。
- **按键与斜杠命令**：

| 操作 | 行为 |
| --- | --- |
| 空闲时回车 | 发送新 prompt（`session.prompt`） |
| 运行中回车 | 作为 **steering 插话**排入（当前助手回合结束后注入） |
| `Esc` | 优先关闭 `/plugins` 等弹窗；无弹窗时中断当前模型流与正在跑的 bash |
| `Tab` 或 `/thinking` | 循环切换思考显示：`auto`（生成时展开/完折叠）→ `expand`（全展开）→ `hide`（隐藏） |
| `/plugins` / `/tools` | 弹出面板查看已加载扩展（含注册的工具）与当前可用工具 |
| `/new` | 开启新会话：清空上下文并切换新的会话文件（旧会话文件保留） |
| `/compact` | 空闲时把当前上下文压缩为摘要（保留安全边界内的最近消息；失败不改变会话） |
| `/fork` | 复制当前分支全部 entry 到新会话文件并继续 |
| `/branch <entryId>` | 切到历史节点继续（entryId 见 `/tree`；仅内存 leaf，退出重开会回到文件末尾） |
| `/tree` | 查看会话树：`●` 当前分支 / `○` 其他分支、8 位 entry id 与摘要 |
| `/help` / `/exit` | 查看帮助 / 退出 TUI |
| `Ctrl+C` | 运行中：中断当前任务；空闲时：退出 TUI |

## 最小扩展机制（插件化、不污染内核）

扩展宿主是 `cli` 里的 `ExtensionRunner`（`packages/cli/src/extensions/`），**`@kern/agent` 和 `@kern/ai` 代码零改动**：
- 放置位置：把扩展文件放进项目的 `.kern/extensions/*.ts`（默认不自动加载，需要显式加 `--trust-project-extensions`），或用 `--extension <路径>` 显式指定（可重复多个，始终允许）。
- 扩展写法：默认导出一个 `factory(api)` 函数，可用 API：
  - `api.registerTool(tool)`：注册自定义工具（并入模型可用工具列表，`/tools` 可见）；
  - `api.on('before_tool_call' | 'after_tool_call' | 'context' | 'session_start' | 'turn_end' | 'agent_end', handler)`（兼容旧 `onBeforeToolCall`）：事件聚合与拦截，首个 block 短路，支持 `terminate`；
  - `api.appendEntry(customType, data)`、`api.appendSystemPrompt(text)`、`api.confirm(title, detail?)` 与 `api.cwd`；
  - `api.setStatus(key, text)`：往 TUI 状态栏写一小段状态文本（传 `undefined` 移除）。
- 最小示例（仓库自带 `examples/extensions/hello-status.ts`，注册状态栏文本和一个 `get_current_time` 工具）：

```ts
import type { ExtensionFactory } from '@kern/cli'

const extension: ExtensionFactory = (api) => {
  api.setStatus('my-ext', 'my-ext: ready')
  api.registerTool({
    name: 'my_tool',
    label: 'My Tool',
    description: '示例工具',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: 'hello' }], details: undefined })
  })
}
export default extension
```

扩展同时作用于 **print、JSON、交互 TUI 三种模式**（如上面的示例扩展也可以在 `-p` 模式下用自然语言让它调 `get_current_time`）。

## 🐶 项目特色：核心层打底，后续 Dogfooding 自举进化

Kern 采用一种有意的开发方式（dogfooding / self-improvement）：

1. **核心层人工 + 强模型打底**：`@kern/ai`（流式协议、Provider、校验）、`@kern/agent`（循环、队列、工具调度）与 `@kern/cli` 基础骨架先由人和强模型做扎实，并配好回归测试。地基不交给随机性较大的试错流程。
2. **后续添砖加瓦交给 Kern 自己来写**：TUI、统计模块、事件归约器、扩展插件等外围功能，**直接用 `bun run cli` 驱动本地模型（如 LM Studio 上的 Qwen）在仓库分支上编写实现与测试**——也就是“用 Kern 写 Kern”。
3. **强模型负责 review 与修改**：每个小切片跑通本地测试后，交给强模型（如 Claude / GPT / Kimi 等）审查 `git diff`：检查架构分层是否越界、边界条件与资源清理是否有 bug，提出修改意见或直接修订，直到通过硬验收再合入。

为什么这样设计（一箭双雕）：
- **逼出真实的内核改进信号**：本地模型在外围功能上卡壳，往往暴露了 Kern 自身 harness 的问题（比如工具报错文本是否清晰、上下文是否膨胀、中断是否干净），用自家工具吃自己的狗粮最容易发现这些真实缺陷。
- **成本与学习兼得**：多轮试错和重复实现交给免费的本地模型，昂贵的强模型只花在关键的契约设计与 review 环节；人在这个过程中专注架构取舍与把关。

**自举开发的 4 条纪律**（执行清单见 [docs/upgrade/tui.md](docs/upgrade/tui.md)）：
- **契约先行**：每次只给一个切片，先把接口签名、文件白名单和测试要求写进 prompt。
- **分支隔离**：在独立 `feat/*` 分支跑，跑完看 `git diff` 和 `git status`，不在 `main` 上直接让模型试错。
- **硬裁判 + 安全护栏**：必须本地跑过 `bun run typecheck` / `bun run lint` / `bun test` 才算完成；CLI 提供 `--max-turns` 和 `Ctrl+C` 优雅中断防跑飞。
- **Review 不可省**：执行模型自报“测试通过”不算数，必须由强模型 review diff 后才能合并。

这套自举流程已沉淀为项目自建 Skill [`.agents/skills/dogfood-self-evolution`](.agents/skills/dogfood-self-evolution/SKILL.md)：内置「强模型写测试契约 + 本地模型只写实现」分工铁律、切片红绿灯与七步闭环（含「规则回填」强制收尾），并附带开箱即用的派活采集脚本 `scripts/run-dogfood.ts`。以后直接对 AI 说「用 dogfooding 模式实现 XXX」即可触发。

## 与 PI 的对照

保留并实现的 PI 核心机制：

- **三层单向依赖与独立 SDK 形态**：`ai` 不知道 agent，`agent` 不知道 UI / 会话存储。
- **统一流式协议**：所有 Provider 翻译成 `AssistantMessageEvent`（`start` / `text_*` / `thinking_*` / `toolcall_*` / `done` / `error`），核心原语是 `EventStream`。
- **Agent Loop 语义**：turn = 一次助手响应 + 工具执行；`AgentMessage` 经 `transformContext` → `convertToLlm` 才进入模型；`AgentEvent` 对 UI 暴露完整生命周期。
- **队列与中断**：`steer`（当前回合结束后注入）与 `followUp`（Agent 本应停止时注入）双队列；`AbortSignal` 全链路取消。
- **工具执行**：`execute(toolCallId, params, signal, onUpdate)`；并行执行、结果按助手消息里的源顺序落盘；`beforeToolCall` / `afterToolCall` 钩子；`terminate` 提前结束；输出被 `length` 截断时整批工具判失败。
- **会话持久化**：JSONL 文件 + 带头部与 `id/parentId` 的 entry 树；按 active branch 重建上下文。
- **Harness 最小集**：`AgentSession`、核心 4 工具 + `@kern/tools` 5 个可选工具、`system-prompt`（从 cwd 向上收集 `AGENTS.md` + Skills/todo/扩展区段）、print / JSON 模式。

当前版本刻意简化 / 未包含（按层对照 PI）：

| PI | Kern 当前版本 |
| --- | --- |
| 几十家 Provider、模型目录、OAuth、images/classifier | 单个 OpenAI-compatible 适配器 + faux |
| system prompt 分段与工具声明写入 transcript（`sections` / `toolsAdded` / `toolsRemoved`） | `{ systemPrompt, messages, tools }` 独立字段，请求时组装 |
| `pi-tui`、交互模式 | 基于 React Ink 的极简 TUI（思考折叠、工具卡片、双行状态栏、steer、Esc 中断、斜杠命令） |
| extensions / skills / prompt templates / themes / packages | 精简扩展 hooks（事件聚合 / appendEntry / appendSystemPrompt / 轻量 confirm / protect-env 示例）+ Skills 发现与 `/skill:`；prompt templates / themes / packages 不包含 |
| compaction / branch_summary / context_edit / fork / RPC | 已实现空闲 compaction + `/compact`（JSONL v2）、`/fork` `/branch` `/tree`、`--continue`；`model_change` / `branch_summary` / `label` 仅 reserved，飞行中压缩未做 |
| pi-schema（完整 JSON Schema 校验与类型转换） | 手写 JSON Schema 子集校验，严格类型不做转换 |
| thinking level / max tokens 等模型能力矩阵 | 仅透传 `maxTokens` / `temperature` |

## AI 协作体系（AGENTS.md + .agents/）

参考 `skill-kit`（grimoire）初始化了七层 AI 协作与写作体系：

- 根目录 [AGENTS.md](AGENTS.md)：跨工具总入口（导航 + 红线 + 索引）。
- `.agents/rules/`：分层边界（内核极简不污染）、spec-first 闸门、verification 自检、决策沉淀、代码与教学写作规范（引用 `belos-street`）、git 提交规范。
- `.agents/workflows/`：新功能 / 修缺陷 / 重构 / 紧急修复四条流程。
- `.agents/skills/`：经 grimoire 安装的 `belos-street`、`grill-me`、`ai-collab-system-bootstrap`（记录于 `.grimoire.json`）。
- `.agents/memory/decisions.md`：长期决策日志。
- 机器校验：可选启用 `git config core.hooksPath .githooks` 启用 `commit-msg` 校验（≥3 个 packages 非测试代码文件须带 change-id）。

## 开发与验证

```bash
bun run check        # typecheck + lint + format:check + test + eval:validate
bun test packages evals/runner    # packages 383 + evals/runner 29 = 412 条（含 TUI、compaction、新包与评测 runner）
bun run test                     # 全量 415 条（含 scripts/check-spec-first.test.ts 3 条）
bun run typecheck
bun run lint
bun run format
```

测试覆盖：事件流；JSON Schema 校验；OpenAI-compatible SSE 解析（文本 / thinking / 工具调用 / 错误 / abort / 请求体转换）；faux Provider；Agent Loop（事件顺序、并行/串行、hooks、terminate、截断、steer/followUp、错误、abort、异常补偿与工具配对规范化）；Agent 类；SessionManager（新建 / 恢复 / 内存 / 分支 / 损坏文件）；核心 4 工具 + `@kern/tools` 工具；system prompt；AgentSession（compaction / 取消 / todo 动态注入）；print/JSON 模式；`.env` 解析与优先级；扩展 hooks / Skills / MCP；TUI Markdown / confirm 浮层；CLI 端到端（本地 mock OpenAI 服务、会话恢复、DEFAULT_MODEL 与 `--no-api-key`、`--list-models`）；evals 任务校验 / 轨迹指标 / 评分聚合 / 脱敏 / auth proxy 与 mock server。教程示例脚本已实际跑通验证。

## 能力评测（KernBench）

`evals/` 是面向「模型 + Kern harness」的端到端能力评测集（不是单元测试）：通过黑盒 CLI 调用执行真实任务，在临时沙箱中用隐藏 `verify.ts`、事件轨迹与退出码判分，覆盖 bugfix / feature / refactor / tool-recovery / instruction / session / compaction / safety / reliability。完整说明见 [docs/evals.md](docs/evals.md)。

```bash
bun run eval:validate              # 离线校验 16 个任务集
bun run eval:quick                 # quick 子集（默认 dev split）
bun run eval -- --mock --split dev # 确定性 reliability 任务（无需真实模型）
bun run eval -- --split all        # 完整 dev + holdout（真实模型经本地 auth proxy，Key 不进 bash 环境）
```

真实 API Key 只存在于 runner / 本地代理内存，CLI 只拿到本地 proxy URL + `--no-api-key`；落盘产物统一脱敏。`evals/results/` 已 gitignore，基线摘要放 `evals/baselines/`（基线口径：`deepseek-v4.1-flash` 真实模型任务 14/14 + mock reliability 2/2，合计 16/16；干净提交 `1760248` 已于 2026-12-31 重跑 16/16，`kernDirty=false`）。

## 目录结构

```
kern/
├── packages/
│   ├── ai/       @kern/ai
│   ├── agent/    @kern/agent
│   ├── cli/      @kern/cli（含扩展宿主、Skills/MCP 接线与交互控制器）
│   ├── tui/      @kern/tui（React Ink 纯视图组件，ink/react 依赖隔离于此）
│   ├── tools/    @kern/tools（glob/ls/grep/web_fetch/todo_write 可选工具）
│   └── mcp/      @kern/mcp（极简 stdio MCP 客户端）
├── examples/extensions/     # 示例扩展（hello-status.ts、protect-env.ts）
├── evals/                   # KernBench 能力评测：runner / mocks / tasks（不是 workspace 包）
├── docs/
│   ├── architecture.md        # 当前架构契约 + SVG 架构图（assets/architecture.svg）
│   ├── evals.md               # KernBench 使用说明、任务格式、评分与沙箱边界
│   ├── teaching/              # 小白 HTML 教程 + 可运行示例
│   ├── upgrade/               # 插件化升级路线（TUI / 插件系统 / compaction / MCP 等）
│   ├── changes/               # spec-first 变更文档归档
│   └── templates/             # 变更文档模板
├── .agents/                   # AI 规则 / 工作流 / 技能 / 决策记忆
├── AGENTS.md                  # AI 协作总入口
├── package.json
└── tsconfig.json
```

## 路线图（M4+）

完整插件化方案、优先级与包拆分原则见 [docs/upgrade/README.md](docs/upgrade/README.md)；按功能、状态与对应文档整理的总大纲见 [docs/upgrade/outline.md](docs/upgrade/outline.md)。概要：

- **M4**：M4a 已完成（`--continue`、`AGENTS.md` 向上查找）；M4b/M4c 按 1.0 精简版完成（扩展 hooks / protect-env / confirm、`@kern/tools`、Skills、`/skill:`）；完整扩展治理与 `--tools` / Prompt Templates 等暂缓
- ~~**M5a（已实现）**~~：新包 `@kern/tui` 基于 React Ink 的交互 TUI（依赖隔离、思考折叠、双行状态栏）+ 最小 `ExtensionRunner`（已用 dogfooding 方式完成，见 `docs/upgrade/tui.md` 第八节复盘）
- ~~**M5b（已完成）**~~：compaction 上下文压缩（`/compact` + 自动阈值）与会话树分支（`/fork` `/branch` `/tree`）
- ~~**M4a（已完成）**~~：`--continue` 恢复当前目录最近会话、`AGENTS.md` 向上查找注入（token footer 已在此前完成）
- **M6**：MCP 精简 stdio 客户端已完成（`.kern/mcp.json` 接入与清理）；HTTP/resources 等不做
- **M7**：D2 SDK 导出整理已完成；RPC 模式、会话导出、system prompt 写入 transcript 暂缓

> **协议范围（D15）**：只支持 OpenAI Chat Completions 兼容端点；明确不内置 Anthropic Messages / OpenAI Responses / Gemini 等原生协议 Provider，其它模型通过兼容网关或翻译层接入。

## 致谢

架构、协议命名与关键机制均学习自 MIT 许可的 [PI](https://github.com/earendil-works/pi)（`pi-ai` / `pi-agent-core` / `pi-coding-agent`）。本仓库是学习用途的极简重写，不是 PI 的替代品。

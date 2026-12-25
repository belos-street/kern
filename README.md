# Kern — 极简版 PI 架构的 Coding Agent

> 按 [PI（earendil-works/pi）](https://github.com/earendil-works/pi) 的分层架构与事件契约重建的极简实现：**`ai` → `agent` → `cli`** 三层单向依赖，帮助逐个文件对照学习 PI 的设计。
>
> 状态：v0.2 最小闭环已实现（95 条测试，支持 `.env`、本地模型与思考流输出）。旧 v0.1 钩子/插件草案归档在分支 `archive/v0.1-draft`（已推送远端）。
>
> 📖 新手入门教程：[docs/teaching/index.html](docs/teaching/index.html)（浏览器直接打开的离线 HTML） · 🚀 升级路线：[docs/upgrade/README.md](docs/upgrade/README.md) · 🤖 AI 协作入口：[AGENTS.md](AGENTS.md)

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
| | `src/agent-loop.ts` | `runAgentLoop` / `runAgentLoopContinue`：turn 循环、队列、并行/串行工具执行 |
| | `src/agent.ts` | `Agent`：状态、`subscribe`、`prompt` / `continue` / `steer` / `followUp` / `abort` |
| `@kern/cli` | `src/session-manager.ts` | JSONL + `id/parentId` 会话树、恢复与单分支追加 |
| | `src/tools/*` | `read` / `write` / `edit` / `bash` 内置工具 |
| | `src/system-prompt.ts` | 基础规则 + 工具清单 + cwd + `AGENTS.md` |
| | `src/agent-session.ts` | `AgentSession`：Agent + 持久化 + 工具 + prompt |
| | `src/print-mode.ts` | print（文本）与 JSON（每事件一行 JSONL）输出 |
| | `src/cli.ts` | 命令行入口与参数解析 |
| | `src/env.ts` | 零依赖 `.env` / `.env.local` 加载（不覆盖 shell 环境变量） |

更细的契约、事件顺序与设计取舍见 [docs/architecture.md](docs/architecture.md)。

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

## CLI

```
kern -p "<prompt>"          文本模式（默认）：流式输出助手文本，错误写到 stderr
kern --json "<prompt>"      JSON 模式：每个 AgentEvent 一行 JSON
```

| 选项 | 说明 |
| --- | --- |
| `-p`, `--print` | 文本模式（默认） |
| `--json` / `--mode <text\|json>` | 输出模式（显式 `--json` / `--mode` 优先于 `-p`，不会互相覆盖回 text） |
| `--thinking` | text 模式下流式打印思考过程（TTY 灰色显示，非 TTY 用 `▸ 思考过程` 前缀） |
| `--show-tools` | text 模式下把工具调用与耗时摘要写到 stderr（stdout 保持纯回答文本） |
| `--model <id>` | 模型 id，默认 `$KERN_MODEL` → `$DEFAULT_MODEL` → `gpt-4o-mini` |
| `--base-url <url>` | OpenAI-compatible 端点，默认 `$KERN_BASE_URL` / `$OPENAI_BASE_URL` |
| `--api-key <key>` | API Key，默认 `$KERN_API_KEY` / `$OPENAI_API_KEY` |
| `--no-api-key` | 强制不发送 `Authorization` 请求头（本地模型推荐开启） |
| `--list-models` | 请求 `GET {base-url}/models` 打印模型 id 后退出（不创建会话文件） |
| `--cwd <dir>` | 工作目录，默认当前目录；启动前校验目录必须存在（不存在直接报错退出，不建会话文件） |
| `--session <file>` | 打开已有会话 JSONL 并恢复上下文 |
| `-h`, `--help` | 帮助（含使用示例） |

会话文件位置：`~/.kern/sessions/<encoded-cwd>/<timestamp>_<session-id>.jsonl`，可用 `KERN_SESSION_DIR` 覆盖根目录。

```jsonl
{"type":"session","version":1,"id":"uuid","timestamp":"2026-12-25T06:00:00.000Z","cwd":"/path/to/project"}
{"type":"message","id":"a1b2c3d4","parentId":null,"timestamp":"...","message":{"role":"user","content":[{"type":"text","text":"hi"}],"timestamp":1}}
{"type":"message","id":"e5f6g7h8","parentId":"a1b2c3d4","timestamp":"...","message":{"role":"assistant",...}}
```

字段按 PI 的树形协议（`id` / `parentId`）设计，v0.1 只实现单分支追加与恢复；分支 / fork / compaction 见路线图。

## 与 PI 的对照

保留并实现的 PI 核心机制：

- **三层单向依赖与独立 SDK 形态**：`ai` 不知道 agent，`agent` 不知道 UI / 会话存储。
- **统一流式协议**：所有 Provider 翻译成 `AssistantMessageEvent`（`start` / `text_*` / `thinking_*` / `toolcall_*` / `done` / `error`），核心原语是 `EventStream`。
- **Agent Loop 语义**：turn = 一次助手响应 + 工具执行；`AgentMessage` 经 `transformContext` → `convertToLlm` 才进入模型；`AgentEvent` 对 UI 暴露完整生命周期。
- **队列与中断**：`steer`（当前回合结束后注入）与 `followUp`（Agent 本应停止时注入）双队列；`AbortSignal` 全链路取消。
- **工具执行**：`execute(toolCallId, params, signal, onUpdate)`；并行执行、结果按助手消息里的源顺序落盘；`beforeToolCall` / `afterToolCall` 钩子；`terminate` 提前结束；输出被 `length` 截断时整批工具判失败。
- **会话持久化**：JSONL 文件 + 带头部与 `id/parentId` 的 entry 树；按 active branch 重建上下文。
- **Harness 最小集**：`AgentSession`、四个内置工具、`system-prompt`（含 `AGENTS.md`）、print / JSON 模式。

v0.1 刻意简化 / 未包含（按层对照 PI）：

| PI | Kern v0.1 |
| --- | --- |
| 几十家 Provider、模型目录、OAuth、images/classifier | 单个 OpenAI-compatible 适配器 + faux |
| system prompt 分段与工具声明写入 transcript（`sections` / `toolsAdded` / `toolsRemoved`） | `{ systemPrompt, messages, tools }` 独立字段，请求时组装 |
| `pi-tui`、交互模式 | 仅 print / JSON 模式 |
| extensions / skills / prompt templates / themes / packages | 无（扩展点先在 `AgentOptions` 的 hooks 上） |
| compaction / branch_summary / context_edit / fork / RPC | session 格式预留树字段，仅单分支追加与恢复 |
| pi-schema（完整 JSON Schema 校验与类型转换） | 手写 JSON Schema 子集校验，严格类型不做转换 |
| thinking level / max tokens 等模型能力矩阵 | 仅透传 `maxTokens` / `temperature` |

## AI 协作体系（AGENTS.md + .agents/）

参考 `skill-kit`（grimoire）初始化了七层 AI 协作与写作体系：

- 根目录 [AGENTS.md](AGENTS.md)：跨工具总入口（导航 + 红线 + 索引）。
- `.agents/rules/`：分层边界（内核极简不污染）、spec-first 闸门、verification 自检、决策沉淀、代码与教学写作规范（引用 `belos-street`）、git 提交规范。
- `.agents/workflows/`：新功能 / 修缺陷 / 重构 / 紧急修复四条流程。
- `.agents/skills/`：经 grimoire 安装的 `belos-street`、`grill-me`、`frontend-design`、`ai-collab-system-bootstrap`（记录于 `.grimoire.json`）。
- `.agents/memory/decisions.md`：长期决策日志。
- 机器校验：可选启用 `git config core.hooksPath .githooks` 启用 `commit-msg` 校验（≥3 个 packages 非测试代码文件须带 change-id）。

## 开发与验证

```bash
bun run check        # typecheck + lint + test
bun test packages    # 95 条测试
bun run typecheck
bun run lint
bun run format
```

测试覆盖：事件流；JSON Schema 校验；OpenAI-compatible SSE 解析（文本 / thinking / 工具调用 / 错误 / abort / 请求体转换）；faux Provider；Agent Loop（事件顺序、并行/串行、hooks、terminate、截断、steer/followUp、错误、abort）；Agent 类；SessionManager（新建 / 恢复 / 内存 / 分支 / 损坏文件）；四个内置工具；system prompt；AgentSession；print/JSON 模式；`.env` 解析与优先级；CLI 端到端（本地 mock OpenAI 服务、会话恢复、DEFAULT_MODEL 与 `--no-api-key`、`--list-models`）。教程 3 个示例脚本已实际跑通验证。

## 目录结构

```
kern/
├── packages/
│   ├── ai/       @kern/ai
│   ├── agent/    @kern/agent
│   └── cli/      @kern/cli
├── docs/
│   ├── architecture.md        # 当前架构契约 + SVG 架构图（assets/architecture.svg）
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

完整插件化方案、优先级与包拆分原则见 [docs/upgrade/README.md](docs/upgrade/README.md)。概要：

- **M4**：`--continue` 会话恢复、插件系统 `ExtensionRunner`（宿主在 `cli`，内核 0 改动）+ 审批 / `.env` 保护扩展、`@kern/tools` 可选工具包与 Skills 渐进加载
- **M5**：新包 `@kern/tui` 基于 **React Ink** 的 TUI（依赖隔离在该包，借鉴 PI 布局与双行状态栏：插件状态、token 与缓存命中率、上下文占比）与交互模式、compaction 压缩与会话树分支
- **M6**：MCP 客户端插件、Anthropic Messages 第二 Provider（验证 `Models` 与事件协议中立性）
- **M7**：RPC 模式与更完整的 SDK 导出、system prompt 写入 transcript

## 致谢

架构、协议命名与关键机制均学习自 MIT 许可的 [PI](https://github.com/earendil-works/pi)（`pi-ai` / `pi-agent-core` / `pi-coding-agent`）。本仓库是学习用途的极简重写，不是 PI 的替代品。

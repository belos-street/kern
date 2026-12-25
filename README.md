# Kern — 极简版 PI 架构的 Coding Agent

> 按 [PI（earendil-works/pi）](https://github.com/earendil-works/pi) 的分层架构与事件契约重建的极简实现：**`ai` → `agent` → `cli`** 三层单向依赖，帮助逐个文件对照学习 PI 的设计。
>
> 状态：v0.2 最小闭环已实现（82 条测试）。旧 v0.1 钩子/插件草案归档在分支 `archive/v0.1-draft`。

## 架构

```
packages/cli    AgentSession · SessionManager(JSONL 树) · 工具(read/write/edit/bash) · system prompt · print / json
     │ 依赖
     ▼
packages/agent  Agent 状态机 · agentLoop · AgentEvent · steer / followUp 队列 · 工具并发与 hooks
     │ 依赖
     ▼
packages/ai     Message / Tool / Model 类型 · AssistantMessageEvent · EventStream · Models · Provider
     │
     ▼
LLM API（OpenAI-compatible）/ faux（测试用脚本模型）
```

每一层都可以独立使用：`@kern/ai` 只懂模型调用，`@kern/agent` 只懂循环与状态，`@kern/cli` 才是 coding agent 产品层。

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

更细的契约、事件顺序与设计取舍见 [docs/architecture.md](docs/architecture.md)。

## 快速开始

需要 [Bun](https://bun.sh)（仓库开发与测试都在 Bun 1.4 上验证）。

```bash
bun install

# 使用任意 OpenAI-compatible 端点，例如 OpenAI / DeepSeek / GLM / OpenRouter / Ollama
export OPENAI_API_KEY=sk-...
export OPENAI_BASE_URL=https://api.openai.com/v1   # 可省略
export KERN_MODEL=gpt-4o-mini                     # 可省略

# 单次任务：文本输出
bun run cli -p "列出当前目录下的文件"

# 单次任务：JSONL 事件流
bun run cli --json -p "读取 package.json 并总结"

# 恢复已有会话继续对话
bun run cli --session ~/.kern/sessions/<encoded-cwd>/<file>.jsonl -p "继续"
```

DeepSeek 示例：

```bash
OPENAI_API_KEY=... OPENAI_BASE_URL=https://api.deepseek.com/v1 KERN_MODEL=deepseek-chat \
  bun run cli -p "把 README 里过时的段落改掉"
```

## CLI

```
kern -p "<prompt>"          文本模式（默认）：流式输出助手文本，错误写到 stderr
kern --json "<prompt>"      JSON 模式：每个 AgentEvent 一行 JSON
```

| 选项 | 说明 |
| --- | --- |
| `-p`, `--print` | 文本模式（默认） |
| `--json` / `--mode <text\|json>` | 输出模式 |
| `--model <id>` | 模型 id，默认 `$KERN_MODEL` 或 `gpt-4o-mini` |
| `--base-url <url>` | OpenAI-compatible 端点，默认 `$KERN_BASE_URL` / `$OPENAI_BASE_URL` |
| `--api-key <key>` | API Key，默认 `$KERN_API_KEY` / `$OPENAI_API_KEY`（本地端点可留空） |
| `--cwd <dir>` | 工作目录，默认当前目录；`--session` 时默认用会话记录的 cwd |
| `--session <file>` | 打开已有会话 JSONL 并恢复上下文 |
| `-h`, `--help` | 帮助 |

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

## 开发与验证

```bash
bun run check        # typecheck + lint + test
bun test packages    # 82 条测试
bun run typecheck
bun run lint
bun run format
```

测试覆盖：事件流；JSON Schema 校验；OpenAI-compatible SSE 解析（文本 / thinking / 工具调用 / 错误 / abort / 请求体转换）；faux Provider；Agent Loop（事件顺序、并行/串行、hooks、terminate、截断、steer/followUp、错误、abort）；Agent 类；SessionManager（新建 / 恢复 / 内存 / 分支 / 损坏文件）；四个内置工具；system prompt；AgentSession；print/JSON 模式；CLI 端到端（本地 mock OpenAI 服务 + 会话恢复）。

## 目录结构

```
kern/
├── packages/
│   ├── ai/       @kern/ai
│   ├── agent/    @kern/agent
│   └── cli/      @kern/cli
├── docs/
│   └── architecture.md
├── package.json
└── tsconfig.json
```

## 路线图（M4+）

- compaction entry + token 估算（设计已预留在 `SessionEntry` 联合类型）
- 树形分支 / fork / 切叶，带 `branch_summary`
- skills、prompt templates、extensions 事件总线
- 极简 TUI / 交互 REPL
- 第二个 Provider（Anthropic Messages）验证协议中立性
- RPC / 更完整的 SDK 导出、system prompt 写入 transcript

## 致谢

架构、协议命名与关键机制均学习自 MIT 许可的 [PI](https://github.com/earendil-works/pi)（`pi-ai` / `pi-agent-core` / `pi-coding-agent`）。本仓库是学习用途的极简重写，不是 PI 的替代品。

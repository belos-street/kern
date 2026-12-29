# 其它常用功能候选清单（全部插件化 / 包化优先）

> 每个候选功能都标注：**放哪（包归属）**、**用哪个扩展点（改不改内核）**、**学习价值**与**建议阶段**。
> 结论先行：下面绝大部分都不需要碰 `packages/agent` 与 `packages/ai` 的循环代码。
> 施工切片（P3-B/C/D 的依赖、规模、验收）见 [p3-breakdown.md](./p3-breakdown.md)。

## 1. 更多内置/可选工具 → 新 workspace 包 `@kern/tools`

- **位置**：新建 `packages/tools`（包名 `@kern/tools`），每个工具一个文件，只 import `@kern/agent` 的类型，**不依赖 `@kern/cli`**（反过来由 `cli` 选择启用哪些）。
- **为什么单独拆包**：`cli` 默认保持 4 个核心工具（read/write/edit/bash）最干净；用户想用更安全的 grep/glob 工具（减少对 bash 的依赖与审批弹窗）时通过 `--tools read,write,edit,bash,grep,glob` 或扩展开启。

| 候选工具 | 参数与作用 | 实现要点（Bun） | 建议 |
| --- | --- | --- | --- |
| `grep` | `{ pattern, path?, glob? }` 正则搜文本 | 优先探测系统 `rg`（`Bun.spawn(['rg', ...])`）快且尊重 `.gitignore`；没装 `rg` 退回 Node `fs` 简单递归遍历 | M4c |
| `glob` / `find` | `{ pattern, path? }` 按文件名找文件 | `Bun.Glob(pattern).scan({ cwd, onlyFiles: true })` —— **Bun 内置，几行就能写完** | M4c |
| `ls` | `{ path? }` 列目录与大小 | `fs.readdirSync(withFileTypes)` | M4c |
| `git_diff` / `git_status` | 查当前工作区改动 | 包装 `Bun.spawn(['git', 'diff', ...])`，只读安全，模型不用拼 bash 参数 | 可选 |
| `web_fetch` | `{ url }` 抓取网页正文 | 全局 `fetch` + 简单去标签/截断（HTML→Markdown 可后续再做） | 可选 |
| `todo_write` | `{ items: [{ content, status }] }` 维护任务清单 | 工具写内存 state，同时通过 `custom` entry 落盘；在 system prompt 注入当前未完成项 | 配合插件系统做 |

## 2. 权限审批与安全扩展 → 扩展包（零内核改动）

- **拦截点**：`before_tool_call`（挂到 `beforeToolCall`）。
- **策略**：
  - `read` 默许；`write` / `edit` 首次改某文件前询问（`confirm`），选「本会话允许编辑此目录」就记进插件内存 `Set`；
  - `bash` 命令做简单模式识别：`ls` / `cat` / `git status` 等只读前缀直接放行，`rm -rf` / `sudo` / `curl ... | sh` 标红高亮警告并要求显式确认；
  - 非交互 print/JSON 模式下 `ctx.confirm` 不存在，默认策略通过 `--permission ask|allow-readonly|auto` 参数选择（无人值守 CI 可用 `allow-readonly`，写操作直接拒绝并报清晰原因，模型会自己换思路或结束）。
- **路径保护扩展**：单独小扩展，拦截任何对 `.env`、`~/.ssh`、`.git/hooks` 的写入（防护规则放 `layer-boundaries` 精神一致的位置，但代码是插件）。

## 3. Skills 与 Prompt Templates（轻量资源，零内核改动）

### Skills（渐进式披露）

PI 的 skill 设计非常优雅，**完全不靠插件 API 也能做**：

1. 目录约定：`~/.kern/skills/<name>/SKILL.md` 与项目 `.kern/skills/<name>/SKILL.md`（兼容 `.agents/skills/` 也能扫到我们自己刚装的 belos-street 技能！）。
2. 解析 frontmatter（`---` 之间的 `name`、`description`，手写 15 行解析即可，不引 yaml 库）。
3. **system prompt 里只写一段**：

   ```text
   可用技能（当任务匹配描述时，先用 read 工具阅读对应路径的 SKILL.md 全文再执行）：
   - belos-street: 个人编码习惯与最佳实践总纲（位置: /.../SKILL.md）
   - grill-me: 需求澄清（位置: /.../SKILL.md）
   ```

4. 模型觉得任务匹配时，自己调 `read` 工具把 `SKILL.md` 读进来。**这就是 Skills 的本质**：不用向量库、不用改循环，纯靠文件系统 + 工具读取实现按需加载。
5. `/skill:<name> <args>` 斜杠命令：把该 SKILL.md 内容 + args 直接拼成一条 user message 发出去（适合模型没主动读、用户想强制加载的场景）。

### Prompt Templates（提示词模板）

- `.kern/prompts/<name>.md` 里存常用模板（如 `review.md` 写「审查以下改动的边界问题：\n$ARGUMENTS」）；
- 用户输入 `/review 只看安全` 时在 `session.prompt()` 前做字符串替换展开成 user 文本。只改 `cli` 的输入预处理函数。

## 4. ~~第二 Provider：Anthropic Messages~~（2026-12-29 明确不做，保留为历史方案参考）

> **决定（D15）**：不做 Anthropic Messages Provider，也不做 OpenAI Responses / Gemini 等其它原生协议适配；`@kern/ai` 只维护 OpenAI Chat Completions 兼容适配器，其它协议的模型通过兼容网关/翻译层接入（例如 OpenCode Go 的 `/inference/go/openai/v1/chat/completions`）。以下旧方案仅作历史记录，不再排期。
>
> **状态（2026-12-27 历史注记）**：本节当时为提纲，正式动工前需按 spec-first 写 change 文档，至少补齐：thinking signature 回放策略、`reasoningEffort` 的 Provider 中立性、`tool_result` 分组规则、完整 SSE 错误与 `stop_reason`、usage 归一化、`max_tokens` / 鉴权配置、Provider 契约测试清单。

- **位置**：`packages/ai/src/providers/anthropic.ts`（`packages/ai` 的新增文件，不改已有类型）。
- **映射关系**（正好检验 `AssistantMessageEvent` 设计得好不好）：

  | Anthropic 原生 SSE 事件 | 映射成我们的 `AssistantMessageEvent` |
  | --- | --- |
  | `message_start`（含 usage.input_tokens） | `start`（记录 input tokens） |
  | `content_block_start`（`text` / `thinking` / `tool_use`） | `text_start` / `thinking_start` / `toolcall_start`（`contentIndex` = block index） |
  | `content_block_delta`（`text_delta` / `thinking_delta` / `input_json_delta.partial_json`） | `text_delta` / `thinking_delta` / `toolcall_delta` |
  | `content_block_stop` | 对应的 `*_end` |
  | `message_delta`（`stop_reason`: `end_turn` / `max_tokens` / `tool_use`） | 记 stopReason 与 output_tokens；`end_turn`→`stop`、`max_tokens`→`length`、`tool_use`→`toolUse` |
  | `message_stop` | 发出 `done` |
- **消息转换**：`system` 提到请求体顶层 `system` 字段；assistant 的 `toolCall` 转 `type: 'tool_use'`，`toolResult` 转 user 消息里的 `type: 'tool_result'` content block（Anthropic 规定 tool_result 必须放在 user role 的 content 数组里——这是它和 OpenAI 最大的不同，学习价值高）。
- 配置通过环境变量 `ANTHROPIC_API_KEY` + CLI `--provider anthropic` 或自动按 baseUrl 选择。`Models` 的 Provider 注册表天然支持两个 Provider 同时存在（`models.stream` 按 `model.provider` 路由），这能验证我们第二层的 `Models` 抽象不是摆设。

## 5. MCP（Model Context Protocol）客户端插件

- **做成扩展，不进内核**：建独立包 `packages/mcp`（`@kern/mcp`）或作为 `cli` 的 builtin extension。
- **最小范围**：先做 **stdio transport**（MCP server 基本都是 `npx -y @modelcontextprotocol/server-filesystem` 这种本地子进程）：
  - 用 `Bun.spawn` 起子进程，stdin 写 JSON-RPC 2.0（每行一个 JSON，或按 Content-Length 头？**MCP stdio 标准就是 NDJSON 一行一条**，实现很简单）；
  - 握手：`initialize` → `notifications/initialized` → `tools/list` → 每次调用 `tools/call`；
  - 把每个远端 tool 包装成 `AgentTool`：`parameters` 直接用 MCP 返回的 `inputSchema`（天然就是 JSON Schema，我们的校验器正好能吃），`execute` 里发 `tools/call` 并把返回的 `content` 映射为 `TextContent[]`。
- 会话结束时 `session.dispose()` 负责 kill 所有 MCP 子进程（挂在 `session_shutdown` / CLI `finally` 里）。**不要写进 `agentLoop`**，MCP 对循环来说只是多了一批普通 `AgentTool`。

## 6. RPC 模式与观测导出（`cli` 模式层扩展）

- **`--mode rpc`（对标 PI）**：
  - 循环读 `process.stdin` 按行解析 JSON：`{ "type": "prompt", "message": "..." }`、`{ "type": "steer", "message": "..." }`、`{ "type": "abort" }`、`{ "type": "set_model", "model": "..." }`；
  - stdout 只输出 JSON 协议行（事件用现成的 `toJsonEvent` 序列化），诊断日志一律去 stderr；
  - 让 VS Code 插件、其他脚本或桌面端能通过子进程管道驱动 Kern。放 `packages/cli/src/modes/rpc-mode.ts`，完全复用 `AgentSession`。
- **会话导出 / 统计**：订阅 `message_end` 累加 `usage`，`agent_end` 在 stderr 打印一行汇总（`tokens: in 1234 / out 567`）；导出 Markdown/HTML 对话记录脚本放 `scripts/` 即可。

## 7. 优先级建议汇总（一图流决策）

> **注（2026-12-29）**：以下「第一批~第四批」是早期候选草案，当前实际优先级以 [outline.md](./outline.md) 第二节 P 表为准（P1：M5b compaction/分支；其余冻结/可选；原生 Anthropic 等协议 Provider 明确不做，见 D15）。

按「花小力气立刻提升可用性 → 打通插件底座 → 做交互与上下文管理 → 验证生态扩展」推进：

1. **第一批（小改动、高回报）**：`--continue` 找最近会话、父目录链 `AGENTS.md` 收集、stderr token 统计 footer、`@kern/tools` 里的 `grep` + `glob`（有 Bun.Glob 几行搞定）。
2. **第二批（架构精华）**：`ExtensionRunner` 插件系统（含审批插件、`.env` 保护插件）+ Skills 加载器（渐进披露，纯 prompt + read 实现）。
3. **第三批（体验跃迁）**：极简 TUI / 交互 REPL（新 `@kern/tui` 包 + `interactive` 模式）→ compaction + 分支 resume。
4. **第四批（生态验证）**：MCP stdio 插件 + RPC 模式（原 Anthropic Provider 条目已按 D15 取消）。

# Design: Kern 1.0 必须功能

> change-id：`20261231-kern-1.0` · 日期：`2026-12-31`

## 1. 扩展系统精简版（M4b-lite）

- `packages/cli/src/extensions/types.ts`：集中 `ExtensionAPI`、事件类型、handler/result 类型；保留 `registerTool`、`onBeforeToolCall`、`setStatus` 兼容，新增：
  - `on('before_tool_call' | 'after_tool_call' | 'context' | 'session_start' | 'turn_end' | 'agent_end', handler)`
  - `appendEntry(customType, data)`、`appendSystemPrompt(text)`、`confirm(title, detail?) => Promise<boolean>`、`cwd`
- `ExtensionRunner` 聚合顺序注册的 handlers：
  - `before` 首个 block 短路；`after` 顺序叠加覆盖结果；`context` 顺序变换并返回新数组；生命周期事件 `session_start` / `turn_end` / `agent_end` 按注册顺序调用，handler 抛错写 stderr 并继续（不崩循环）。
  - `confirm` 由 runner 的可注入 handler 承载；未绑定（print/JSON 或未就绪）时返回 `false`。
  - `appendEntry` 由 CLI 注入回调，绑定到当前 `sessionRef.sessionManager.appendCustom`（`/new`、`/fork` 后自然切换）。
  - 重名工具在 runner 内拒绝（load 时抛错）；CLI 合并时检测与内置/可选/MCP 工具冲突。
- CLI 接入：把 runner 的 hooks 聚合进 `AgentOptions`（before/after/transformContext）；`appendSystemPrompt` 结果拼到 system prompt；订阅 session 事件转发给 runner；`protect-env` 示例扩展；interactive 模式下绑定 controller 的 `confirm`。
- `InteractiveController` 新增 `confirm(title, detail?)` / `resolveConfirm(allow)` 与 `confirm` 视图状态；`App` 在 confirm 激活时禁用输入框并监听 Y/Enter 允许、N/Esc 拒绝；Esc 优先取消确认。

## 2. `@kern/tools` 与 Skills（M4c-lite）

- 新包 `packages/tools`（`@kern/tools`，private、零运行时依赖，只 type import `@kern/agent`）：
  - `glob`：`Bun.Glob` 扫描 `cwd` 下相对路径，支持 `path` 基准、排序与 500 条/结果截断。
  - `ls`：列目录，目录加 `/` 后缀，排序与截断。
  - `grep`：优先系统 `rg`（`Bun.which` + `Bun.spawn` 参数数组），不可用时 `node:fs` 递归 + `RegExp` 回退；支持 `pattern`、`path`、`glob`，限制匹配数/输出长度，尊重 `AbortSignal`。
  - `web_fetch`：只允许 `http/https`，`fetch` + 15s 超时 + 响应大小上限；`htmlToText` 纯函数做最小 HTML→文本转换（去 script/style/标签、实体解码、压缩空白）。
  - `todo_write`：接收 `todos: TodoItem[]`（`content`、`status: pending|in_progress|completed`），写入 `TodoStore`，返回可读摘要；`formatTodoPrompt` 供 system prompt 注入当前未完成项。
- CLI 接入：`createOptionalTools(cwd, { todoStore })` 组合到默认工具；`todoStore` 基于当前 sessionManager 的 `custom` entry（`customType: 'todo'`）读写；会话恢复时从最新 custom entry 读取 todo 并注入 system prompt；MCP/扩展工具按名称冲突检查。
- Skills（`packages/cli/src/skills-format.ts` 纯函数 + `skills.ts` 发现）：
  - 扫描 `<cwd>/.kern/skills/*/SKILL.md` 与 `<cwd>/.agents/skills/*/SKILL.md`；手写 frontmatter（`name` / `description`）；名称去重（`.kern` 优先）；坏文件跳过并 warning。
  - `renderSkillIndex` 生成 system prompt 技能清单（name/description/绝对路径）；正文不自动注入。
  - `expandSkillCommand(input, skills)` 处理 `/skill:<name> [args]`，返回展开后的 user 文本或错误。
  - CLI 构建 system prompt 时加入技能清单、扩展追加 prompt、todo 提示；TUI 与 print/TUI initialPrompt 预处理 `/skill:`。

## 3. `@kern/mcp` 极简 stdio 客户端

- 新包 `packages/mcp`（private、零运行时依赖，仅 type import `@kern/agent`）：
  - `McpStdioClient`：`Bun.spawn` 启动 `command args`（cwd 透传、env 合并 config.env）；NDJSON JSON-RPC 2.0；`initialize` → `notifications/initialized` → `tools/list`；`callTool(name, args, signal?)` 请求 id 关联、超时（默认 30s）、子进程退出拒绝 pending、`close()` 幂等清理。
  - `mcpToolToAgentTool(client, tool)`：`inputSchema` 作为 `parameters`，结果 `content` 映射 `TextContent[]`（非 text 项 JSON 字符串），`isError`、`details` 保留原结果。
- CLI：读取 `<cwd>/.kern/mcp.json`（`{ "servers": { "<name>": { "command", "args"?, "env"? } } }`）；每个 server 连接失败打印 warning 跳过；工具并入默认工具集；退出/`finally` 关闭全部 client；`/tools` 可见名称与描述。

## 4. TUI Markdown 渲染（E2）

- `packages/tui/src/state/markdown.ts`（纯函数，适合 dogfood）：`parseMarkdown(text)` 返回块列表（heading/paragraph/list-item/code），`parseInline(text)` 返回 span（bold/italic/code）；支持标题 `#`~`###`、围栏代码块（未闭合按到文本末尾处理，流式友好）、无序/有序列表、`**bold**`、`*italic*`、`` `code` ``、段落/换行。
- `packages/tui/src/components/markdown-text.tsx`：按 token 渲染 Ink `<Text>`（heading bold/cyan、code block dim/cyan、列表前缀、inline 样式）；`ChatView` 的 assistant text block 使用它；保持无新增依赖。

## 5. SDK 导出整理

- `@kern/cli` 导出 `AgentSession`、`SessionManager`、`ExtensionRunner` / loader、`buildSystemPrompt` / `loadContextFiles`、tools 工厂、skills/mcp 相关公开类型；`@kern/tools` / `@kern/mcp` 导出主要工厂与类型；README/文档补最小 SDK 用法。

## 6. 工程配置

- `package.json` workspaces 自动包含 `packages/*`；`@kern/cli` 依赖新增 `@kern/tools` / `@kern/mcp`；`tsconfig.json` paths 增加 `@kern/tools` / `@kern/mcp`。
- `oxfmt` / `oxlint` 继续覆盖 `packages`；新增 package 自动纳入。
- 测试：每个新模块就近 `*.test.ts`；CLI 测试补集成（扩展 hooks/protect-env/confirm、Skills、tools、MCP fixture、Markdown 渲染）。

## 7. 层边界符合性

- `@kern/ai` / `@kern/agent` 0 改动；`@kern/tools` 与 `@kern/mcp` 只依赖 `@kern/agent` 类型；`@kern/cli` 组合所有外层能力；`@kern/tui` 仍纯视图（不 import cli）。无新增运行时依赖。

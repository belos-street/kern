# 架构说明

本文记录 Kern 当前版本的层间契约、关键机制与设计取舍。目标是逐个文件对照 PI（`packages/ai`、`packages/agent`、`packages/coding-agent`），便于模仿学习。

## 1. 分层与依赖方向

![Kern 三层架构与数据流](./assets/architecture.svg)

> 图源文件：[architecture.svg](./assets/architecture.svg)（纯 SVG，可直接改）。依赖只能自上而下（`cli → agent → ai`），事件订阅则反向流动（下层把事件推给上层订阅者）。

### Monorepo（Bun Workspaces）

本项目已经是 monorepo：根目录 `package.json` 声明了 `"workspaces": ["packages/*"]`，内含六个 workspace 包：

- `@kern/ai`（`packages/ai`）：无任何运行时依赖。
- `@kern/agent`（`packages/agent`）：依赖 `"@kern/ai": "workspace:*"`。
- `@kern/tui`（`packages/tui`）：React Ink 纯视图包，仅本包含运行时依赖 `ink` 与 `react`（不依赖其他 workspace 包）。
- `@kern/tools`（`packages/tools`）：可选工具包（`glob` / `ls` / `grep` / `web_fetch` / `todo_write`），只 type import `@kern/agent`，零运行时依赖。
- `@kern/mcp`（`packages/mcp`）：极简 MCP stdio 客户端与 `AgentTool` 适配，只 type import `@kern/agent`，零运行时依赖。
- `@kern/cli`（`packages/cli`）：依赖 `"@kern/ai"`、`"@kern/agent"`、`"@kern/tui"`、`"@kern/tools"`、`"@kern/mcp"`（均为 `workspace:*`），通过 `@kern/tui` 间接使用视图组件，不直接 import `ink` / `react`。

Bun 安装后会在各包的 `node_modules/@kern/` 下放指向兄弟包的软链接；`tsconfig.json` 的 `paths` 也直接映射到源码 `src/index.ts`，所以改底层源码无需先 build 就能生效。这与 PI 官方 monorepo（`packages/ai`、`packages/agent`、`packages/coding-agent` 等）的组织方式一致。

后续专用组件**应该**作为新的 workspace 包加入，而不是塞进现有包；通用原则与拆分边界见 [docs/upgrade/README.md](./upgrade/README.md)。

规约：

- `ai` 不知道 agent、会话、工具执行。
- `agent` 不知道会话文件、system prompt 构造、输出模式；它只驱动 `AgentMessage[]` 与 `AgentTool[]`。
- `cli` 负责产品层拼装：把 `Agent`、`SessionManager`、内置工具、system prompt 与输出模式组合成 `AgentSession`。
- 每层都可以独立 import 使用：`Models.complete()` 可直接调模型；`Agent` 可脱离 CLI 单独使用；`AgentSession` 可当 SDK。

## 2. `@kern/ai` 契约

### 2.1 消息与内容块（`src/types.ts`）

- 内容块：`TextContent`、`ThinkingContent`、`ToolCall { id, name, arguments, argumentsError? }`。
- 消息：`SystemMessage` / `UserMessage` / `AssistantMessage` / `ToolResultMessage`。
- `AssistantMessage` 带 `api` / `provider` / `model` / `usage` / `stopReason` / `errorMessage?` / `durationMs?`，与 PI 一致，便于消息自描述。
- `Tool.parameters` 是 JSON Schema（唯一真源），不引入 Zod 或 schema builder。
- `Context`：`{ systemPrompt?, messages, tools? }`。这是早期版本的刻意简化：PI 会把 prompt 分段与工具声明写进 transcript 的 system message，本仓库先用独立字段，等做 compaction / 分支时再演进。

### 2.2 流式事件协议（`src/types.ts` + `src/event-stream.ts`）

`AssistantMessageEvent` 是 Provider 与 Agent 之间的唯一协议：

```
start (partial)
  ├─ thinking_start → thinking_delta* → thinking_end
  ├─ text_start     → text_delta*     → text_end
  └─ toolcall_start → toolcall_delta* → toolcall_end
done (reason: stop | length | toolUse, message)
```

- 请求失败或中止时可直接以 `error` 结束（`reason: error | aborted`，`error: AssistantMessage`），也可在 `start` 之后以 `error` 结束。
- `partial` 是「进行中的响应」共享对象：`text_start` 时文本为空，只通过 `*_delta` 增长，最终由 `*_end` 给出完整内容。
- `EventStream<T, R>`：队列 + 等待者双缓冲，`push` / `end` / `[Symbol.asyncIterator]` / `result()`。消费方可以晚于生产者开始迭代，也能随时 `await stream.result()`。
- `AssistantMessageEventStream` 在 `done` / `error` 时给最终消息补 `durationMs`（消息时间戳早于流创建时间时不补，兼容转发响应）。
- Provider 契约：**永不 throw**，失败编码进事件流；`Models.stream()` 对未注册 Provider 返回 `error` 流。

### 2.3 校验（`src/validation.ts`）

`validateToolArguments(tool, toolCall)`：

- 支持 JSON Schema 子集：`type`（含数组联合与 `integer`）、`properties`、`required`、`items`、`enum`、`additionalProperties: false`。
- 路径格式与 PI 对齐：根为 `root`，嵌套用点号（如 `edits.0.oldText`）。
- 校验前 `structuredClone` 参数，防止工具修改 transcript 里的原始调用块。
- 严格类型、不做类型转换（PI 的 pi-schema 会把 `"42"` 转成 `42`，这里故意不抄，保持最小实现）。
- `ToolCall.argumentsError`（流式 JSON 解析失败）直接变成可读错误。

### 2.4 Provider（`src/providers/`）

`openai-compatible.ts`：

- 请求：`POST {baseUrl}/chat/completions`，`stream: true`、`stream_options: { include_usage: true }`，`messages` 由 `systemPrompt` + 上下文消息转换而来。
- 消息转换：assistant 的 `toolCall` 块 → `tool_calls`；`toolResult` → `role: "tool"`；错误 / 中止或只有 thinking 的助手消息跳过（没有可回放内容）。
- 流解析：逐行读 SSE `data:`，到 `[DONE]` 结束；`finish_reason` 映射 `stop` / `length` / `tool_calls` / `content_filter`；`usage` 在带 `usage` 的 chunk 上取。统一 Usage 语义：`input` 为非缓存输入（OpenAI-compatible 映射为 `max(0, prompt_tokens - cacheRead)`，`cacheRead = cached_tokens ?? prompt_cache_hit_tokens ?? 0`），`cacheRead` / `cacheWrite` 单列，`totalTokens = input + output + cacheRead + cacheWrite`，避免 TUI 上下文占比与未来 compaction 阈值重复计算缓存。
- `delta.reasoning_content` 或 `delta.reasoning` → thinking 块；`delta.content` → text 块；`delta.tool_calls` 按 `index` 累积参数。
- 参数增量：每个 delta 尝试 `JSON.parse`，成功就更新 `partial` 里的 `arguments`；结束时仍不合法则 `arguments: {}` + `argumentsError`。
- 有工具调用且 `finish_reason` 为 `stop` 时归一为 `toolUse`；没有 `finish_reason` 就结束的流按错误处理。
- 中止：`AbortSignal` 传入 `fetch`，捕获 `AbortError` / 已 abort 状态 → `error` 事件（`stopReason: "aborted"`）。
- 鉴权：`options.apiKey` → `config.apiKey` → `OPENAI_API_KEY`；`apiKey` 为 `undefined` 或空字符串时不发 `Authorization`（兼容本地 LM Studio / Ollama）。

`faux.ts`：按顺序消费 `FauxResponse[]`（或函数），逐块发标准事件；支持 `delayMs`（abort / steering 时序测试）、`chunkSize`、错误与 usage。

## 3. `@kern/agent` 契约

### 3.1 类型（`src/types.ts`）

- `AgentMessage = Message | CustomAgentMessages[keyof CustomAgentMessages]`，应用可通过声明合并注入自定义消息（如 UI 通知）；`convertToLlm` 负责在调用模型前过滤 / 转换。
- `AgentTool<TParams, TDetails>`：`name` / `label` / `description` / `parameters`（JSON Schema）/ `execute(toolCallId, params, signal, onUpdate)` / `executionMode`。默认 `TParams = object`，具体工具声明自己的参数类型，在 harness 里可直接放进 `AgentTool[]`。
- `AgentToolResult`：`content`（回填模型）、`details`（给 UI / 日志）、`isError?`、`terminate?`。
- `AgentLoopConfig`：`model`、`convertToLlm`、`transformContext?`、`getApiKey?`、`beforeToolCall?`、`afterToolCall?`、`toolExecution?`、`getSteeringMessages?`、`getFollowUpMessages?`。
- `AgentEvent`：`agent_start` / `agent_end`、`turn_start` / `turn_end`、`message_start` / `message_update` / `message_end`、`tool_execution_start` / `tool_execution_update` / `tool_execution_end`。
- 刻意没有 `finishTurn` / `prepareRequest` / `prepareNextTurn`（PI 用来接入 compaction / 动态 prompt）；等 M4 有 compaction 需求再按需补。

### 3.2 Agent Loop（`src/agent-loop.ts`）

工具执行子系统拆在同目录内部模块 `src/tool-execution.ts`（不从包入口导出），`agent-loop.ts` 只保留循环编排与流式响应转换；`AgentEventSink` 定义在 `src/types.ts`。

主循环结构（与 PI 一致）：

```
agent_start → turn_start → prompt 消息 message_start/end
loop outer（followUp）:
  loop inner（工具调用 / steering）:
    若非首轮: turn_start
    注入 pending 消息（message_start/end）
    streamAssistantResponse:
      transformContext → convertToLlm → 快照 Context → streamFn
      将 Provider 增量事件转成 message_start / message_update（message_update 带 assistantMessageEvent）
    stopReason 为 error/aborted → turn_end（空工具结果）→ agent_end，返回
    执行工具（若有）→ 追加 toolResult 消息 → turn_end
    pending = getSteeringMessages()
  followUps = getFollowUpMessages()，有则回到 inner
agent_end
```

工具执行细节：

- 顺序判定：`config.toolExecution === "sequential"`，或批次里任意工具的 `executionMode === "sequential"` → 串行；否则并行。
- 并行模式：先按源顺序逐个 `tool_execution_start` + 预检（找工具、校验参数、`beforeToolCall`）；可立即得出结果的（未找到 / 参数非法 / 被 block）当场 `tool_execution_end`；其余并发执行，`tool_execution_end` 按完成顺序发射，但 `toolResult` 消息与 `turn_end.toolResults` 仍按助手消息里的源顺序。
- 钩子时序：`tool_execution_start` → 参数校验 → `beforeToolCall`（可 `block`，其 `reason` 作为错误结果文本，可带 `terminate`）→ `execute`（`onUpdate` 触发 `tool_execution_update`，并在 `tool_execution_end` 前 flush）→ `afterToolCall`（按字段覆盖 `content` / `details` / `isError` / `terminate`）→ `tool_execution_end` → `toolResult` 消息事件。
- 错误处理：工具抛错 / 返回 `isError: true` 都转成 `isError` 的 `toolResult`；`beforeToolCall` 也包在 try/catch 内，参数校验失败不会中断循环。
- `terminate` 规则：本批**所有**最终结果的 `terminate === true` 时跳过下一轮自动模型调用。
- `length` 截断：助手消息带工具调用但 `stopReason === "length"` 时，全部工具都不执行，逐个回填「参数可能被截断，请重发」的错误结果。
- `streamAssistantResponse` 会把 `llmMessages` 与 `tools` 做一次浅拷贝快照，避免 Provider 持有的上下文引用被后续消息追加污染。
- 与 PI 的差异：没有 `declareToolChanges`（system message 里的工具增量声明），因为当前版本的 prompt / 工具不在 transcript 里。

### 3.3 Agent 类（`src/agent.ts`）

- 内部状态：`systemPrompt`、`model`、`tools`、`messages`（赋值时拷贝数组）、`isStreaming`、`streamingMessage`、`pendingToolCalls`、`errorMessage`。
- `subscribe(listener)`：按注册顺序 `await` 监听器；`agent_end` 监听器完成前 `waitForIdle()` 不返回（`isStreaming` 也保持 true）。
- `prompt()`：忙时抛错，提示用 `steer()` / `followUp()`；字符串 prompt 转成 `{ role: "user", content: [{ type: "text", text }], timestamp }`。
- `continue()`：末尾是 assistant 时，先消费 steering 队列，再消费 followUp 队列（等价于带队列消息的继续），否则抛错；末尾是 user / toolResult 时走 `runAgentLoopContinue`。
- `steer()` / `followUp()`：分别进 `PendingMessageQueue`，支持 `all` 与 `one-at-a-time`（默认）两种出队模式；`peekQueuedMessages()` 预览下一次将被注入的消息。
- `abort()`：中止当前 `AbortController`；循环收到 aborted 响应后把该助手消息记入 `messages` 与 `state.errorMessage`。
- 运行期异常（如 `streamFn` 同步抛错）：`handleRunFailure` 合成一条 `stopReason: "error"` 的助手消息，并补发 `message_start/end`、`turn_end`、`agent_end`，保证订阅者看到完整生命周期。
- `reset()`：清空 messages / 队列 / 运行标志，保留 prompt / model / tools。

## 4. `@kern/cli` 契约

### 4.1 SessionManager（`src/session-manager.ts`）

JSONL 文件结构：

```
{"type":"session","version":2,"id":uuid,"timestamp":ISO,"cwd":"/project"}
{"type":"message","id":"8位hex","parentId":null|id,"timestamp":ISO,"message":AgentMessage}
{"type":"compaction","id":"8位hex","parentId":id,"timestamp":ISO,"summary":"...","firstKeptEntryId":id|null,"tokensBefore":123}
{"type":"custom","id":"8位hex","parentId":id,"timestamp":ISO,"customType":"todo","data":...}
```

- `create(cwd, { dir?, id? })`：写入 header，路径 `dir/<encoded-cwd>/<fileTimestamp>_<id>.jsonl`；`encoded-cwd` 去前导分隔符并把 `/ \ :` 换成 `-`（与 PI 规则一致）；`SESSION_VERSION = 2`。
- `open(path)`：兼容读取 `version: 1` / `2`；按文件顺序重放 entry，`leafId` 指向最后一条；校验重复 id 与缺失 parent（断链显式报错，不静默截断）。
- `SessionEntry` 联合：`message` / `compaction` / `custom` 为 M5b 生产类型；`model_change` / `branch_summary` / `label` 为 reserved（仅保留类型）；未知 `type` 解析为 `unknown` opaque entry（保留 `raw` 留在树里，不产出模型消息）。
- 内存接口：`getBranch(leafId)`（未知 leaf / 断链 / 环显式报错）、`buildMessages()`、`setLeaf(id)`、`getEntry(id)`、`getCustomEntries(customType?)`。
- 写入口：`appendMessage`、`appendCompaction(summary, firstKeptEntryId, tokensBefore)`（追加前校验边界）、`appendCustom(customType, data)`，均以当前叶子为父节点同步 `appendFileSync`。
- `buildMessages()`：无 compaction 时返回 active branch 上的消息；遇最后一个 `compaction` 时返回「`前情摘要：\n<summary>` 的 user 消息 + `firstKeptEntryId` 起的保留区间消息 + compaction 之后的后续消息」。`firstKeptEntryId` 必须为 null 或分支上位于上次 compaction 之后的 `user` / `assistant` 消息（不能是 `toolResult`），否则显式报错。
- `fork()`：复制 active branch 上全部 entry（含 compaction / custom / unknown，保留 id/parentId 链）到新会话文件，header 写新 id 与 `parentSession`；内存会话返回复制后的新内存会话。`list(cwd, { dir?, onInvalid? })`：按 header.cwd 匹配、mtime 降序列出 `.jsonl`，损坏文件跳过并回调。
- `compaction.ts` 纯函数：`estimateTextTokens` / `estimateMessageTokens` / `estimateMessagesTokens`（CJK 约 1 token/字，其它字符约 3.5 字符/token）、`renderTranscriptForSummary`（工具输出每条截 2000 字符、总预算 = 模型窗口 25% token × 3.5 换算字符后与 24,000 取小、最低 2,000；按码点截断避免切断 surrogate；更早消息省略）、`SUMMARIZE_SYSTEM_PROMPT`、`SUMMARY_MAX_TOKENS = 2048`。
- 写入路径用同步 `appendFileSync`，**先写盘成功再更新内存**（写盘失败不改 `entries` / `leafId`）；向 v1 会话文件追加 `compaction` / `custom` 前会把 header 首行升级为 `version: 2`。

### 4.2 工具（`src/tools/` + `@kern/tools`）

所有工具接收 `cwd` 工厂化，相对路径相对 `cwd` 解析（`resolveToolPath`）；失败通过 `throw` 交给 Agent Loop 转成错误结果。CLI 默认工具集 = 核心 4 工具（`cli/src/tools/`）+ 可选工具（`@kern/tools`）+ MCP 工具 + 扩展工具；工具合并时检测重名并报错。`todo_write` 通过 `TodoStore` 写入当前会话 `custom` entry（`customType: 'todo'`），恢复会话时注入当前 todo 到 system prompt。

| 工具 | 参数 | 行为 |
| --- | --- | --- |
| `read` | `path`, `offset?`, `limit?` | 带行号读取（`行号\t内容`）；默认 2000 行、单行超 2000 字符截断；越界 / 空文件给出提示文本 |
| `write` | `path`, `content` | 自动建父目录并覆盖写入 |
| `edit` | `path`, `oldText`, `newText`, `replaceAll?` | 精确字符串替换；`oldText` 必须唯一（否则需 `replaceAll: true`）；用 `replace(fn)` / `split-join` 避免 `$` 替换语义 |
| `bash` | `command`, `timeout?`（秒） | `bash -c` 在 `cwd` 执行；捕获 stdout / stderr / exit code；默认 120s 超时，可被 `AbortSignal` kill；输出超 30k 字符截断；非零退出 / 超时 / 中止 `isError: true` |
| `glob`（`@kern/tools`） | `pattern`, `path?` | `Bun.Glob.scanSync` 查文件，路径排序，最多 500 条 |
| `ls`（`@kern/tools`） | `path?` | 列目录，目录名加 `/` 后缀，按名称排序，最多 500 条 |
| `grep`（`@kern/tools`） | `pattern`, `path?`, `glob?` | 优先系统 `rg`（参数数组、10s 超时），不可用时 `node:fs` 递归 + `RegExp` 回退；最多 200 条 / 20k 字符 |
| `web_fetch`（`@kern/tools`） | `url` | 仅 `http/https`，15s 超时，HTML 经 `htmlToText` 转可读文本，输出上限 30k 字符 |
| `todo_write`（`@kern/tools`） | `todos: Array<{ id?, content, status }>` | 校验 content 非空与 status（`pending/in_progress/completed`），写入会话 `custom` entry 并返回格式化清单 |

### 4.3 System Prompt（`src/system-prompt.ts`）

- 固定基础规则按启用的工具名条件生成（例如有 `bash` 才提示用它跑命令 / 测试）。
- `Available tools:` 列出工具名与描述首行。
- `<cwd>...</cwd>` 与 `AGENTS.md`：`loadContextFiles(cwd)` 从 cwd 逐级向上到文件系统根查找 `AGENTS.md`，跳过空文件，按「根目录 → … → cwd」顺序返回；`buildSystemPrompt` 把每份渲染成独立 `<project_instructions path="...">` 块（父级通用规则在前、子级更具体规则在后），显式 `contextFiles` 覆盖自动发现结果。**v1 限制/风险**：会一直找到文件系统根，可能读到 `$HOME/AGENTS.md` 或 `/AGENTS.md`；不做大小上限与内容转义，应只信任本机可见目录；后续可加 git root 边界 / 大小截断。
- `extraSections?`：CLI 在基础 prompt 后追加扩展的 `appendSystemPrompt`、Skills 清单（`renderSkillIndex`）与当前 todo 提示（`formatTodoPrompt`）；Skills 只注入 name/description/路径，不自动读全文；`/skill:<name>` 在 CLI / TUI 侧展开为一条 user message（`SKILL.md` 全文 + `User args: ...`）。

### 4.4 AgentSession（`src/agent-session.ts`）

- 构造时：`SessionManager`（默认新建）→ `tools`（默认 `createTools(cwd)`）→ `systemPrompt`（默认 `buildSystemPrompt`）→ 用 `sessionManager.buildMessages()` 作为 `Agent.initialState.messages`（恢复会话）。
- 监听 `Agent` 事件：`message_end` 时把消息追加进会话，但 `stopReason` 为 `error` / `aborted` 的助手消息不落盘，避免恢复时把失败响应回放给模型。`AgentSession` 默认通过 `convertToLlm` 统一过滤不可回放消息（`error` / `aborted` 或既无文本也无 `toolCall` 的助手消息），不依赖单个 Provider 的转换兜底，保证换第二 Provider 时契约一致；若调用方传入自定义 `agentOptions.convertToLlm`，先过滤再交给自定义转换。
- `startNewSession()`：创建同目录新的会话文件（旧文件保留；内存会话仍为内存会话）并 `agent.reset()`；TUI `/new` 使用该接口，避免新消息继续挂在旧 leaf 下导致恢复时旧对话复活。
- `compact(options?)`：仅空闲可调用；入口快照 `sessionManager` / `leafId`，设置 `compacting` 互斥标记；从最新消息按 token 估算保留最近预算（`min(8000, contextWindow * 25%)`，最小 500）并回退到 `user` / `assistant` 安全边界（不跨过上次 compaction）；待摘要消息由 `buildMessages(boundaryEntry.parentId)` 计算（不靠对象引用 indexOf）。用 `streamFn` 发一次不带 tools、`maxTokens: 2048` 的摘要请求（输入为 `renderTranscriptForSummary` 渲染的纯文本），默认 120s 超时；`abort()` 可中止当前压缩。摘要为 error/aborted/`length`/空、超时，或 `await` 后 session/leaf/streaming 状态变化时抛错且不写 entry；成功后先校验再 `appendCompaction` + `reloadContextFromSession()`。摘要请求不落盘、不进入 TUI 统计。
- `prompt()` 自动压缩：空闲时若 active branch 上「最后一次 compaction 之后」的最后一条有效 assistant 的 `usage.input + cacheRead + cacheWrite > contextWindow * 0.75`，先执行一次 `compact()`（失败记录到 `lastCompactionError` 并继续正常对话）；若 `usage - 当前有效消息估算 token > 阈值`（固定开销本身已超阈值，压缩无收益）则跳过，避免每轮重复压缩；v1 仅在空闲点检查，长任务单次 run 中途不压缩。
- `reloadContextFromSession()`：空闲时 `agent.state.messages = sessionManager.buildMessages()`；`branchTo(entryId)` 先计算 `buildMessages(entryId)` 成功后再 `setLeaf` 并赋消息（失败不改 leaf）；`forkSession()`：`sessionManager.fork()` + reload 并返回新 `SessionManager`；`compacting` 期间 `prompt` / `compact` / `branchTo` / `forkSession` / `startNewSession` 显式拒绝。
- 转发 `prompt` / `abort` / `waitForIdle` / `subscribe`，暴露 `agent`、`sessionManager`、`messages`、`model`；`dispose()` 中止运行并取消订阅。

### 4.5 输出模式与 CLI（`src/print-mode.ts` + `src/cli.ts`）

- `text`：把 `message_update` 里的 `text_delta` 直接写到 stdout，结束后补换行；出现错误时往 stderr 写 `Error: ...` 并返回退出码 1。可选 `thinking: true`（`--thinking`）流式打印思考内容（TTY 下用 `\x1b[2m\x1b[90m` 暗色并在结束/转正文时恢复 `\x1b[0m`），可选 `showTools: true`（`--show-tools`）把工具开始参数摘要与结束耗时/成败写到 stderr。
- `json`：每个 `AgentEvent` 一行 JSON；`message_update` 会剥掉 cumulative `partial` 快照，只保留 `assistantMessageEvent`（对齐 PI JSON 模式减少体积的做法）。模型错误已体现在事件流中（`stopReason = 'error'` 的 `message_end`），stdout 不混入额外文本，退出码仍为 `1`；`aborted` 返回 `130`。
- `cli.ts`：手写参数解析（无依赖），支持 `-p` / `--json` / `--mode` / `--thinking` / `--show-tools` / `--max-turns` / `-i`（`--interactive` / `-tui` / `--tui`）/ `--local` / `--choose` / `--reasoning-effort` / `--extension` / `--trust-project-extensions` / `--model` / `--base-url` / `--api-key` / `--no-api-key` / `--context-window` / `--list-models` / `--cwd` / `--session` / `-c`（`--continue`）/ `-v`（`--version`）/ `--help`；在 TTY 下不传 prompt 也会自动进入交互模式；显式 `--json` / `--mode` 优先于 `-p`（记录 `modeExplicit` 防止顺序覆盖）；`--session` 时默认沿用会话 header 里的 `cwd`；`--continue` 与 `--session` 互斥（stderr 报错退出 1），否则按当前 cwd 用 `SessionManager.list(cwd)` 取 mtime 最新 session 并 `open`，头部损坏或打开失败的文件逐个跳过并 stderr 输出 `Warning: 跳过损坏的会话文件 ...`，无可用历史时提示并新建会话；启动前校验工作目录存在且为目录，否则退出码 1 且不建会话文件。`bash.ts` 也会在 spawn 前校验 `cwd` 存在，避免 `posix_spawn` 返回误导性的 `'bash' ENOENT` 错误给模型。`--local` 通过 `model-config.ts` 的 `resolveConnectionConfig` 切本地预设（`--model`/`--base-url`/`--api-key` > `LOCAL_MODEL`/`LOCAL_BASE_URL`/`KERN_API_KEY` > 本地默认，且不读取云端 `OPENAI_API_KEY`）；`--reasoning-effort` / `KERN_REASONING_EFFORT` 经 `StreamOptions.reasoningEffort` 由 OpenAI-compatible Provider 透传为请求体 `reasoning_effort`（`off` 关闭模型思考，未设置不发送），不修改 `@kern/agent` 循环。模型上下文窗口优先级：`--context-window` > `KERN_CONTEXT_WINDOW` > 对 localhost 端点探测 LM Studio `GET /api/v0/models` 的 `loaded_context_length`（缺失时用 `max_context_length`）> 内置已知模型表（`deepseek-flash` → `1048576`）> 默认 `128000`；`packages/cli/src/model-config.ts` 负责解析、探测与已知模型表（500ms 超时、失败回退），因此 TUI 状态栏能显示本地模型实际加载的上下文（如 `qwen4` 默认 498779 → `/499k`，`deepseek-flash` → `/1049k`）。`packages/cli/package.json` 已声明 `bin.kern`，`cd packages/cli && bun link` 后可直接使用全局 `kern -v` / `kern -tui` 命令。`--choose` 在创建会话前通过 `@kern/tui` 的 `mountStartupPicker` 挂载 `StartupPicker` Radio 选择页（模型：默认/本地；思考档位：默认/off/low/medium/high/xhigh；`↑↓` 循环选择、`Tab`/`←→` 切换分组、`Enter` 确认、`Esc`/`Ctrl+C` 取消）；确认后按所选连接配置与上下文窗口创建会话，取消返回 0 且不创建会话文件；`--choose` 仅允许交互 TTY，不能与 `-p`/`--json`/`--list-models` 同用；挂载结束先 `clear()` 擦除选择页帧再 unmount。帮助文本与着色由 `packages/cli/src/help.ts` 负责：`renderHelp(useColor)` 按行/Token 给标题、分区、参数 flag、`<占位符>`、环境变量与注释着色且不改变可见文本；`shouldUseColor(stream, env)` 遵循 TTY + `NO_COLOR` / `FORCE_COLOR` / `TERM=dumb` 约定，非 TTY 输出保持纯文本。
- **护栏与优雅退出（只在 `cli` 层实现，`agent` 0 改动）**：`--max-turns <n>` 通过订阅 `turn_start` 计数，并在 `agentOptions.beforeToolCall` 里在 `turnCount > maxTurns`（前 N 轮工具已执行完，第 N+1 次又请求工具）时返回 `{ block: true, terminate: true }` 拦截该批工具并跳过后续自动 LLM 调用，干净结束循环，返回退出码 `2` 并在 stderr 说明原因。`SIGINT`（Ctrl+C）注册一次性监听器：第一次调用 `session.abort()` 优雅中止流与子进程（退出码 `130`），第二次强制退出。`print-mode.ts` 对 `stopReason === 'aborted'` 的消息单独处理为退出码 `130`，不再往 stderr 打 `Error: Request was aborted`。
- `.env`（`src/env.ts`）：Bun 会自动加载当前目录的 `.env`；`loadEnvFiles()` 额外兜底项目根目录的 `.env` / `.env.local` 与当前目录 `.env.local`，且**从不覆盖已有 shell 环境变量**；`KERN_DISABLE_ENV_FILES=1` 时跳过所有 env 文件加载（测试隔离）。模型优先级：`--model` > `KERN_MODEL` > `DEFAULT_MODEL` > `gpt-4o-mini`；API key 优先级：`--api-key` > `KERN_API_KEY` > `OPENCODE_API_KEY` > `OPENAI_API_KEY`（`--local` 只读 `KERN_API_KEY`）。
- OpenCode 请求头：`buildOpenAICompatibleHeaders` 统一生成 `User-Agent: kern/<version>`，`opencode.ai` 端点额外带 `x-opencode-session`；CLI 用可变 headers 容器在每次请求前按当前 `AgentSession.sessionManager.header.id` 刷新（`/new` `/fork` 后切新 id），`--list-models` 复用同一构造。摘要请求在 `streamFn` 选项里显式传 `reasoningEffort: 'off'`，CLI 包装仅在调用方未指定时才注入全局 `--reasoning-effort`。
- 本地模型：用 `--base-url http://127.0.0.1:1234/v1`（LM Studio）或 `http://127.0.0.1:11434/v1`（Ollama）指定端点，`--no-api-key` 传入空字符串 `''` 阻断 Provider 内部对 `OPENAI_API_KEY` 的兜底，避免把云端密钥发给本地服务。

### 4.6 交互 TUI 与扩展运行时（`@kern/tui` + `cli` 交互/扩展模块）

结构（依赖单向，`ai` 与 `agent` 仍然 0 运行时依赖、0 插件代码）：

```
@kern/tui (packages/tui)：React Ink 纯视图组件 + mountTuiApp（封装 Ink render）
  - src/components/{app,chat-view,markdown-text,confirm-panel,editor-input,spinner,status-footer,thinking-block}.tsx  纯视图组件（测试就近）
  - src/state/{editor-input-reducer,markdown,editor-input-layout,overlay-scroll,editor-focus-animation}.ts  纯函数归约 / Markdown 解析 / 布局与滚动
  - src/{index,mount,test-utils,types}.ts  包出口、Ink 挂载封装、测试辅助与共享视图类型
  ↑ workspace 依赖（@kern/cli 只依赖 @kern/tui，不直接 import react / ink）
@kern/tools (packages/tools)：可选工具包 glob / ls / grep / web_fetch / todo_write（仅 type import @kern/agent）
@kern/mcp (packages/mcp)：极简 stdio MCP 客户端 + AgentTool 适配器（仅 type import @kern/agent）
@kern/cli：
  - src/interactive/adapter.ts         AgentEvent → ChatBlock[] 不可变归约（T2 自举产物）
  - src/interactive/stats-provider.ts  Token / CH 缓存命中率 / 上下文占比纯函数（T1 自举产物）
  - src/interactive/controller.ts      InteractiveController 纯 TS 控制器（不依赖 React，可单测），含 confirm / /skill:
  - src/modes/interactive-mode.ts      TTY 挂载 @kern/tui、非 TTY 回落 print、30ms 合帧更新
  - src/extensions/{types,runner,loader}.ts  ExtensionAPI / 事件 hooks 聚合 / 工具与 prompt 扩展 / 加载器
  - src/tools/{index,extended}.ts      核心 4 工具 + 可选工具组合
  - src/{skills,skills-format,todo-store,mcp}.ts  Skills 发现与展开 / todo custom entry / .kern/mcp.json 运行时
```

关键契约与真实 PTY 实测踩坑结论：

- **思考块时间线**：`adapter.ts` 按 `(assistantSeq, contentIndex)` 归约 thinking / text 块（`key` 为 `th-<seq>-<idx>` / `tx-<seq>-<idx>`），工具块 key 为 `tool-<toolCallId>`（并行工具乱序结束原地更新、保持源顺序）；`tool_execution_start/end` 不受 `activeAssistant` 限制。控制器按「一次 assistant 回合组 + 其后的工具执行」分组挂进 `entries`（用户消息来自 `message_start` role=user，避免手动回显与事件回显重复）。
- **思考折叠三态**：`thinkingMode` 为 `'auto' | 'expand' | 'hide'`（`/thinking` 或 `Tab` 循环切换）：`auto` 在 streaming 时展开、完成折叠成 `▸ 已思考 Xs · N 字`；`expand` 全展开；`hide` 不渲染思考块。
- **输入与快捷键**：运行中回车调用 `agent.steer()`（插话），空闲时调用 `session.prompt()`；`Esc` 优先关闭弹窗（`/plugins` `/tools` `/help` 等），否则 `session.abort()`；空闲时 `Ctrl+C` 退出、运行中 `Ctrl+C` 中断。
- **会话命令**：`/compact`（空闲时摘要压缩，overlay 显示保留起点/压缩前估算 token/摘要）、`/fork`（复制当前分支到新会话文件）、`/branch <entryId>`（切叶+重建上下文，清空渲染 entries）、`/tree`（列出全部 entry：`●` 在当前分支、`○` 不在，显示 8 位 id 与摘要/角色/工具信息，用于取 entryId）；运行中均拒绝并提示等待；`/branch` 的 leaf 切换只在内存，直接退出重开会回到文件最后一行。
- **输入框聚焦动画、横向视口与光标锚点**：`EditorInput` 用 Ink 内置 `useAnimation`（200ms/帧，8 帧青蓝呼吸色板 `state/editor-focus-animation.ts`，亮/暗背景均保持对比度）驱动边框颜色脉冲；动画状态只留在组件内，不触发上层控制器或整棵 `App` 重渲染。`disabled` 时 `isActive: false` 停表，边框与提示符转灰并 `setCursorPosition(undefined)` 隐藏光标。输入保持单行：`fitEditorInputValue`（`state/editor-input-layout.ts`）在超出内容宽度时保留 `… + 尾部连续后缀`（不拆宽字符），真实终端光标由 `useBoxMetrics` + `useCursor` 锚定到可见文本末尾（中文输入法候选框跟随光标），提交仍用完整输入值；动画重渲染不改布局，不破坏历史输入与粘贴换行提交。
- **共享动画与 Overlay 滚动**：`Spinner` 与输入框动画都走 Ink 的 `useAnimation` 共享调度器（30fps 渲染节流）；`OverlayPanel`（`components/overlay-panel.tsx` + `state/overlay-scroll.ts`）按终端行数把正文限制在最多 12 行（为面板边框/标题/提示 + 输入框 + 状态栏预留 11 行），标题/正文/提示按内容区列宽截断避免折行撑高，超出时显示 `↑↓ 滚动 x-y/n` 并用上下键滚动、overlay 切换时重置偏移；`App` 在 overlay 打开时给输入框传空 `history`，避免上下键滚动同时触发历史召回。
- **思考档位展示**：`--reasoning-effort` / `KERN_REASONING_EFFORT` 显式设置时，`InteractiveController` 把档位透传到 `StatusFooterProps.reasoningEffort`，状态栏第二行显示 `思考 <level>`；未设置时不渲染该段，保持原布局。`--thinking` 与 `/thinking` 仍只控制思考内容展示，与模型侧思考强度无关。
- **模型错误展示**：Provider 保持不 throw，把连接失败 / HTTP 非 2xx / SSE 错误编码为 `error` 事件与 `AssistantMessage.errorMessage`；上层 `InteractiveController` 在 assistant 的 `message_end` 检测 `stopReason === 'error'`，用 overlay 展示「模型请求失败 · <model id>」、原始错误、模型 / 端点与排查提示；若还没流出任何内容则移除空 assistant 占位，已有部分块则保留。`aborted` 只清理空占位、不弹错误。`--json` 模式同步返回退出码 `1`。
- **Ink 8 三个必须注意的实测行为**（已在代码里处理）：
  1. **CI 环境变量陷阱**：Ink 8 `resolveInteractiveOption` 检测到 `CI=true` 时，即使 stdout 是 TTY 也默认走非交互缓存分支（界面只在退出 unmount 时一次性写出来）。`mountTuiApp` 显式传 `interactive: true` 覆盖（因为上层已做 TTY 门槛）。
  2. **粘贴 / 同批字节合并**：Ink 8 把同一批到达的 `"/plugins\r"` 合并成单个 `input` 字符串（`key.return=false`）。`EditorInput` 用 `stateRef` 同步镜像最新输入，按键处理收敛到纯函数 `editor-input-reducer.ts`，并对 `input` 内的 `\r`/`\n` 拆分提交（首段接上当前缓冲立即 `onSubmit`）。
  3. **进程收尾**：`mountTuiApp` 传 `exitOnCtrlC: false` 让快捷键走我们自己的中断/退出逻辑；CLI 入口 `import.meta.main` 最后显式 `process.exit(exitCode)`（`main()` 本身仍返回退出码供测试），防止残留句柄让 TUI 退出后进程挂住。
- **扩展契约（`ExtensionAPI`）**：扩展文件默认导出 `factory(api)`，支持 `registerTool`、`onBeforeToolCall`（兼容旧接口）、`on(event, handler)`（`before_tool_call` / `after_tool_call` / `context` / `session_start` / `turn_end` / `agent_end`）、`setStatus`、`appendEntry(customType, data)`、`appendSystemPrompt(text)`、`confirm(title, detail?)` 与只读 `cwd`。注册顺序聚合：before 首个 block 短路、after 顺序叠加覆盖结果、context 顺序变换并传数组副本；单个 handler 异常写 stderr 并继续，不中断循环。重名扩展工具在 load 时抛错；CLI 合并核心工具 / 可选工具 / MCP 工具 / 扩展工具时也检查重名。`appendEntry` 写入当前 `sessionRef.sessionManager` 的 custom entry（`/new` / `/fork` 自动跟随）；`appendSystemPrompt` 收集的区段与 todo 提示在 `AgentSession` 每次 `prompt()` 前刷新 system prompt（`promptSections`）并追加。`confirm` 在交互模式绑定 `InteractiveController.confirm`（TUI 确认浮层：Enter/Y 允许、Esc/N 拒绝、Ctrl+C 中断；未绑定时写 warning 并返回 `false`）。示例 `examples/extensions/protect-env.ts` 演示 `before_tool_call` 启发式拦截 `.env` / `.env.*`（`.env.example` 除外；bash 按 token 检查 `.env` 文件名，属提示性硬拦截而非安全边界）。加载来源：`--extension <path>` + 可选 `--trust-project-extensions` 自动发现 `.kern/extensions/`（默认关闭）。`--max-turns` 语义仍为允许前 N 轮工具正常执行，CLI 的 `beforeToolCall` 先查护栏再跑扩展拦截，print / JSON / TUI 共享。
- **TUI Markdown 与确认浮层**：`parseMarkdown` / `parseInline` 为纯函数（标题、围栏代码块、无序/有序列表、粗体/斜体/行内代码、段落合并），`MarkdownText` 用 Ink `<Text>` 渲染并接入 `ChatView` assistant 文本块；`ConfirmPanel` 在 `controller.getViewState().confirm` 非空时显示，输入框禁用，`onConfirm(true/false)` 回传 `controller.resolveConfirm`。print 模式仍输出原始文本，避免破坏管道。
- **Skills 与 MCP 接入**：`discoverSkills` 扫描 `<cwd>/.kern/skills/*/SKILL.md` 与 `<cwd>/.agents/skills/*/SKILL.md`（`.kern` 优先，坏文件警告跳过），`renderSkillIndex` 注入 system prompt，`expandSkillCommand` 在 CLI `-p` / TUI `/skill:<name>` 中展开为 user message；CLI 默认工具含 `@kern/tools` 五项，`.kern/mcp.json` 的 `servers` 启动 `McpStdioClient` 并适配为 `AgentTool`，启动失败只告警并跳过，退出 `finally` 关闭全部 client。

## 5. 设计决策记录

| 决策 | 选择 | 原因 |
| --- | --- | --- |
| 事件流实现 | `EventStream`（队列 + `result()`）而非裸 `AsyncGenerator` | 消费者可随时开始消费、可 `await result()`；Provider 异步生产时无需消费者先就位；与 PI 逐行对齐 |
| prompt / tools 位置 | `Context` 独立字段 | 早期版本减少 system message 重放与增量声明复杂度；工具清单 / prompt 变化暂不持久化，等 compaction 再引入 |
| 工具参数真源 | JSON Schema + 手写子集校验 | 与 Provider 协议一致；零依赖；严格校验让模型自己修正参数 |
| 工具并发 | 预检串行、执行并发、结果消息按源顺序 | `beforeToolCall` 看到稳定的上下文；落盘顺序可重放；UI 能按完成顺序实时展示 |
| 取消 | 全链路 `AbortSignal` | Provider fetch / 工具子进程 / Agent 循环统一取消；abort 也走正常 `error` 事件与生命周期 |
| 会话格式 | JSONL + `id/parentId` | 与 PI 会话树思路对齐的 v2 最小字段集（`SESSION_VERSION = 2`）；树形分支 / fork 不需要迁移格式 |
| 持久化时机 | AgentSession 监听 `message_end` 同步追加 | 消息是唯一事实来源；流式中间态不落盘；恢复时直接回灌消息 |
| 错误响应持久化 | 不落盘 error/aborted 助手消息；`convertToLlm` 统一过滤不可回放助手消息 | 恢复会话与后续请求都不会把失败 / 半截响应重新发给模型，Provider 无需各自兜底 |
| 依赖 | 零运行时依赖 | 极简学习项目，HTTP / SSE / JSON Schema 校验均手写，方便对照 PI 的复杂度从哪里来 |
| Provider 协议 | 仅 OpenAI Chat Completions 兼容端点 | 不内置 Anthropic Messages / OpenAI Responses / Gemini 等原生协议（D15）；其它模型经兼容网关/翻译层接入，集中精力在循环与分层 |
| 会话压缩 | 空闲时压缩 + SessionManager 重建 + 消息持久化 | `compaction` 进入 JSONL、`buildMessages` 在边界安全时注入摘要；不在飞行中热替换，摘要基于渲染后的纯文本 transcript（D16） |

## 6. PI 源码对照表

| PI | Kern |
| --- | --- |
| `packages/ai/src/types.ts` | `packages/ai/src/types.ts` |
| `packages/ai/src/utils/event-stream.ts` | `packages/ai/src/event-stream.ts` |
| `packages/ai/src/utils/validation.ts` | `packages/ai/src/validation.ts` |
| `packages/ai/src/models.ts` | `packages/ai/src/models.ts` |
| `packages/ai/src/api/openai-completions.ts` | `packages/ai/src/providers/openai-compatible.ts` |
| `packages/ai/src/providers/faux.ts` | `packages/ai/src/providers/faux.ts` |
| `packages/agent/src/types.ts` | `packages/agent/src/types.ts` |
| `packages/agent/src/agent-loop.ts` | `packages/agent/src/agent-loop.ts` |
| `packages/agent/src/agent.ts` | `packages/agent/src/agent.ts` |
| `packages/coding-agent/src/core/session-manager.ts` | `packages/cli/src/session-manager.ts` |
| `packages/coding-agent/src/core/agent-session.ts` | `packages/cli/src/agent-session.ts` |
| `packages/coding-agent/src/core/system-prompt.ts` | `packages/cli/src/system-prompt.ts` |
| `packages/coding-agent/src/core/tools/{read,write,edit,bash}.ts` | `packages/cli/src/tools/{read,write,edit,bash}.ts`（核心 4 工具）+ `packages/tools/src/*`（`@kern/tools` 可选工具 glob/ls/grep/web_fetch/todo_write） |
| `packages/coding-agent/src/modes/print-mode.ts` | `packages/cli/src/print-mode.ts` |
| `packages/tui/src/components/*`（PI 自研差分终端组件） | `packages/tui/src/components/{app,chat-view,markdown-text,confirm-panel,editor-input,spinner,status-footer,thinking-block}.tsx`（Ink 纯视图实现） |
| `packages/coding-agent/src/modes/interactive/*` | `packages/cli/src/{interactive/controller.ts,modes/interactive-mode.ts}`（纯 TS 控制器 + 挂载层） |
| `packages/coding-agent/src/core/extensions/*`（PI 扩展运行时） | `packages/cli/src/extensions/{types.ts,runner.ts,loader.ts}`（精简扩展宿主：事件 hooks / appendEntry / appendSystemPrompt / confirm） |
| `packages/coding-agent/src/core/mcp/*`（概念对照） | `packages/mcp/src/{client,adapter,schema}.ts`（极简 stdio MCP 客户端与 AgentTool 适配） |

> 注：Kern 把 `agent-loop.ts` 中的工具执行子系统拆为同目录内部模块 `packages/agent/src/tool-execution.ts`（不从包入口导出），循环与流式响应仍在 `agent-loop.ts`。

## 7. 后续演进方向

详细的插件化设计方案、包拆分建议与实施里程碑已经单独归档在 [docs/upgrade/](docs/upgrade/README.md)（核心原则：**内核不加插件注册表**，扩展通过 `ExtensionRunner` 组合现有 hooks 与订阅事件在外层实现）：

1. [插件系统 Extensions](upgrade/plugin-system.md)：宿主在 `cli` 的 `src/extensions/`，聚合 `beforeToolCall` / `afterToolCall` / `transformContext`。
2. [TUI 与交互模式](upgrade/tui.md)：新增 workspace 包 `@kern/tui`（`packages/tui`），`cli` 增加交互模式。
3. [会话分支与 Compaction](upgrade/session-compaction.md)：扩展 `SessionEntry` 与上下文重建算法，用现有 `transformContext` / `state.messages` 注入压缩结果。
4. [其它常用功能](upgrade/more-features.md)：1.0 已落地精简版 `@kern/tools`（glob/ls/grep/web_fetch/todo_write）、Skills、`@kern/mcp`、TUI Markdown/confirm 与 SDK 导出；未实现的审批扩展、RPC 模式等见 [not-doing.md](upgrade/not-doing.md) 与 [release-1.0.md](upgrade/release-1.0.md)（原生 Anthropic 等其它协议 Provider 明确不做，见 D15）。

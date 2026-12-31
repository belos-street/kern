# 升级路线与插件化设计总览

> 定位：本文是 `docs/upgrade/` 的总索引，回答「后续能加什么、按什么顺序加、怎么加才不把 `ai` / `agent` 内核搞脏」。
> 按功能清单、对应文档、当前状态与缺口整理的总大纲见 [outline.md](./outline.md)。
> **当前状态（2026-12-31，1.0）**：P0/P1/P2 已完成；P3 高性价比个人切片已按 [release-1.0.md](./release-1.0.md) 完成（精简扩展 hooks / 轻量 confirm / protect-env、`@kern/tools` + Skills + `/skill:`、`@kern/mcp` 精简 stdio 客户端、TUI Markdown、D2 SDK 导出）；其余企业级/低收益切片冻结或不做，见 [not-doing.md](./not-doing.md)。**协议范围（D15）**：只支持 OpenAI Chat Completions 兼容端点，不内置原生多协议 Provider。
> 原则继承自 PI：**核心小、扩展放外层、harness（`cli`）是能力组装地**。旧 v0.1 那种「内核里建插件注册表 + 钩子洋葱」的方案**不采用**（归档参考：`archive/v0.1-draft`）。

## 一、三条铁律（改任何新功能前先过）

1. **能加在 `cli` 或新 workspace 包的，绝不改 `packages/agent` 或 `packages/ai`**：
   - `agent` 只多一个通用回调字段都是有成本的——每加一处，所有读循环源码的人都要多看一段分支。
   - 判断标准：**「换一个宿主（比如只做 SDK 嵌入，不要 coding 工具）还需要它吗？」** 如果答案是不一定，就不该进内核。
2. **扩展靠「已有回调的组合」与「事件订阅」，不靠修改循环代码**：
   - 我们当前的 `Agent` / `AgentLoopConfig` 已经有：`transformContext`（上下文裁剪/注入）、`convertToLlm`（消息过滤）、`beforeToolCall`（审批/拦截）、`afterToolCall`（结果改写）、`getSteeringMessages` / `getFollowUpMessages`（外部消息注入）。
   - `Agent.subscribe()` 可以拿到全部生命周期事件（`message_*` / `tool_execution_*` / `turn_*` / `agent_*`）。
   - **结论**：权限审批、路径保护、MCP 工具注入、skills 加载、todo 列表、Git 快照、日志追踪、成本统计等 90% 的常见能力，**用现有接口就能在外层实现，`agent` 零改动**。
3. **专用组件用 monorepo workspace 包承载**（呼应问题 6）：
   - 我们已经用上 Bun workspaces（`workspaces: ["packages/*"]`）。新组件按「通用能力」拆包：
     - `packages/tui` → `@kern/tui`：纯终端渲染与键位处理（不知道 `AgentSession` 存在，只接收文本/状态视图模型）。
     - `packages/tools` → `@kern/tools`：可选工具库（grep / glob / ls / git / web-fetch / todo），工具作者侧只依赖 `@kern/agent` 的类型。
     - `packages/plugins/*`（或 `packages/<plugin-name>`）→ 如 `@kern/mcp`（MCP 客户端）、`@kern/plugin-approval`（审批扩展）、`@kern/plugin-git-checkpoint`（Git 快照扩展）。
   - `cli` 通过 `package.json` 的 `"workspace:*"` 依赖把需要的包组装进来。**不要每个小函数都拆一个包**：拆包的标准是「可以独立发布/替换/删除，且有自己的依赖边界」。

## 二、扩展能力的挂点对照表（现状已具备）

| 想加的能力 | 用哪个现有挂点 | 需要改内核吗 |
| --- | --- | --- |
| 写文件 / 执行命令前用户审批 | `AgentOptions.beforeToolCall`（返回 `block: true`） | 否 |
| 禁止碰 `.env` / 保护目录 | `beforeToolCall` 检查 `args.path` | 否 |
| 修改工具返回给模型的内容（脱敏/截断） | `afterToolCall` 返回 `content` 覆盖 | 否 |
| 上下文超长裁剪 / 自动压缩注入 | `transformContext`（返回裁剪后的 `AgentMessage[]`） | 否 |
| 中途给用户插话（steering） | `agent.steer()` 或扩展命令转发 | 否 |
| MCP 外部工具接入 | 把 MCP tool 包装成 `AgentTool`，合并进 `initialState.tools` 或 `agent.state.tools` | 否 |
| Skills 渐进式加载 | system prompt 注入技能清单（name/description/path）+ `/skill:` 模板展开 | 否（只改 `cli` 的 prompt 组装） |
| Todo 列表（Claude Code 风格） | 自定义 `todo_write` 工具 + session 里存 `custom` entry | 否（新增 entry 类型在 `cli`） |
| Git 自动快照 / 一键回滚 | 订阅 `turn_end` / `before_agent_start` 事件跑 `git commit-tree` | 否 |
| 成本 / token 统计 / OTel 观测 | `subscribe` 监听 `message_end` 累加 `message.usage` | 否 |

> 什么时候才允许给 `agent` 加新回调？当多个扩展必须在**严格同一时机**执行且外层组合会导致重复代码时（例如统一的生命周期 hook 链），先在 `cli` 的 `ExtensionRunner` 里做**回调聚合器**，把多个插件的 handler 合并成一个 `beforeToolCall` 传给 `Agent` —— 仍然不需要改 `agent`！这是最关键的工程手法。

## 三、详细方案索引

| 主题 | 文档 | 一句话方案 | 内核改动 |
| --- | --- | --- | --- |
| 插件 / 扩展系统 | [plugin-system.md](./plugin-system.md) | 在 `cli` 实现 `ExtensionRunner`，加载 TS 模块（`pi.registerTool` / `pi.on` / `pi.registerCommand`），由 Runner 把多插件 handler 聚合成传给 `Agent` 的几个函数回调 | **0 改动** |
| TUI 与交互模式 | [tui.md](./tui.md) | 新建 `@kern/tui` 包做渲染原语；`cli` 增加 `interactive` 模式消费 `AgentEvent` 与键位；支持 Esc 中断与 steering | **0 改动** |
| 会话分支与 Compaction | [session-compaction.md](./session-compaction.md) | 扩展 `SessionEntry`（compaction / branch_summary / model_change）；重建上下文 + `transformContext` 注入压缩结果 | **0 改动**（现有 `transformContext` 足够） |
| 其它常用功能 | [more-features.md](./more-features.md) | 扩展工具包、MCP、审批插件、skills、prompt templates、RPC、统计等（§4 原生 Anthropic Provider 已废弃，D15） | 基本全在包外层 |
| P3 冻结项细分 | [p3-breakdown.md](./p3-breakdown.md) | 把 P3 拆成 A1~A8（扩展）/ B1~B8（工具与 Skills）/ C1~C4（MCP）/ D1~D3（RPC/SDK）/ E1~E3（TUI），逐项标依赖、规模、执行建议与验收 | 均在外层 |
| 不做的功能与原因 | [not-doing.md](./not-doing.md) | 个人使用 + 学习定位下明确不做 / 暂缓的企业级能力清单（作用、企业级为何做、我们不做的理由与重新考虑条件），以及重新纳入的高性价比个人功能 | 不适用 |
| 1.0 发布范围与进度 | [release-1.0.md](./release-1.0.md) | 1.0 完成定义、当前进度总览、必须完成/可选/不做的功能清单、实现顺序与发布检查清单 | 不适用 |

## 四、建议演进顺序（里程碑）

当前实际优先级以 [outline.md](./outline.md) 第二节 P 表为准：**P1/P2 已完成；1.0 已按 [release-1.0.md](./release-1.0.md) 完成 M4b/M4c/M6b 的精简切片与 M7 的 D2 SDK 导出**；其余完整扩展治理、HTTP MCP、RPC 等企业级/低收益项冻结或不做；原生 Anthropic 等其它协议 Provider 明确不做（D15）。下表按历史里程碑整理功能与验收标准，并标注当前状态：

| 里程碑 | 优先级 / 状态 | 主题 | 交付物 | 验收标准 |
| --- | --- | --- | --- | --- |
| M4a | **已完成（D17；review 补强）** | 会话实用化 | `--continue` 继续最近会话；上下文文件向上找 `AGENTS.md`；token 用量 footer | 关掉终端后 `--continue` 能接着聊，JSONL 连续无重复 user 消息；多级 `AGENTS.md` 根→cwd 注入 |
| M4b | **1.0 精简版已完成** | 扩展系统 | A1/A2/A4/A5-lite/A6a：事件 hooks、appendEntry/appendSystemPrompt、轻量 confirm、protect-env 示例 | 不开启扩展时 `agent` 行为不变；扩展异常隔离/重名拒绝/会话钩子可用；A3/A6b/A6c/A7/A8 暂缓或不做 |
| M4c | **1.0 精简版已完成** | 工具扩展 + Skills | `@kern/tools`（glob/ls/grep/web_fetch/todo_write）+ Skills 发现与 `/skill:` | 工具默认接入且主路径测试通过；技能只注入清单、`/skill:` 展开全文；`--tools`/Templates 暂缓 |
| M5a | **已完成** | TUI / REPL | `@kern/tui`（React Ink）+ `interactive` 模式 + 启动选择器 | 流式打字不闪屏、工具调用有折叠摘要、Esc 能中断、运行中输入能 steer |
| M5b | **已完成（D16）** | Compaction + 分支 | compaction entry 自动/手动压缩；`/compact`、`/fork`、`/branch`、`/tree`；SessionEntry v2、fork/list/custom | 长会话压缩后模型仍记得前文关键结论；`buildMessages` 正确跳过被压缩段 |
| M6a | **明确不做（D15）** | 第二协议 Provider | 不内置 Anthropic Messages / OpenAI Responses / Gemini 原生协议；统一走 OpenAI Chat Completions 兼容端点/网关 | — |
| M6b | **1.0 精简版已完成** | MCP | `@kern/mcp` 极简 stdio JSON-RPC 客户端 + `.kern/mcp.json` 显式接入与退出清理 | 本地 fixture server tools/list + tools/call 通过；HTTP/resources/prompts/守护进程不做 |
| M7（可选） | **D2 已完成；D1/D3 暂缓** | RPC / SDK 打磨 | D2 SDK 导出整理 + README 用法；D1 `--mode rpc` 与 D3 导出暂缓 | 独立脚本 import 各包完成一轮 prompt；RPC 需要时再开变更 |

> 每个里程碑落地前都按 `.agents/rules/spec-first.md` 在 `docs/changes/<change-id>/` 出三层方案再动源码。

## 五、明确不做（保持极简学习定位）

- **不做内置的多 Agent 编排 / DAG / sub-agent 调度器**：PI 官方明确不做（留给用户自己写扩展或工具）。想实验「子 agent」，写一个调用 `Agent` 的工具即可，不进内核。
- **不做内置 plan mode**：同样留给扩展通过工具和 system prompt 段实现。
- **不做 OAuth / 订阅登录 / 40 家模型目录**：学习版专注协议与循环本身，认证走 API Key 环境变量。
- **不把权限沙箱硬编码进工具**：PI 官方哲学是「工具默认拥有进程权限，安全边界靠容器/沙箱或审批扩展」；我们在 `beforeToolCall` 提供审批扩展即可，不污染工具实现。
- **不内置 Anthropic Messages / OpenAI Responses / Gemini 等原生协议 Provider**：`@kern/ai` 只维护 OpenAI Chat Completions 兼容适配器（D15）。需要调用其它协议的模型时，通过支持 Chat Completions 的兼容网关或翻译层接入（如 OpenCode Go 的 `/inference/go/openai/v1/chat/completions`）。

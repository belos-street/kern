# Kern 1.0 发布范围与进度（Release 1.0 Scope & Plan）

> 定位：**个人使用 + 学习多功能 Agent 核心原理**。1.0 是功能完备里程碑（目标 git tag `v1.0.0`），不是商业产品发布；六个包保持 `private`，不发布 npm。当前为 review 修订后的 1.0 已提交状态（干净基线与发布文档已入库），已发布 tag `v1.0.0`。
> 相关文档：[不做的功能清单](./not-doing.md)、[升级路线总览](./README.md)、[架构事实](../architecture.md)、[KernBench 说明](../evals.md)。
> 最后更新：2026-12-31 · 当前版本：`1.0.0`（tag `v1.0.0`）· 当前基线：`bun run check` **415 pass / 0 fail**，KernBench v0（DeepSeek V4.1 Flash）干净提交 `1760248`（`kernDirty=false`）重跑 16/16（真实模型 14/14 + mock 2/2）。

## 1. 1.0 的完成定义（Release Criteria）

达到以下条件即可打 `v1.0.0`：

1. **核心原理覆盖完整**：三层架构（`ai → agent → cli` + `tui`）、Agent Loop、流式协议、工具执行、会话持久化、compaction、TUI、扩展 hooks、Skills、MCP、Markdown 渲染都可以跑通并有可读文档。
2. **个人日常可用**：能本地/云端模型自由切换，`-p` / `--json` / TUI 三种模式正常，支持 `--continue`、`/compact`、`/fork`、`/branch`、`/tree`、扩展、Skills、`web_fetch`、`todo_write`、MCP 工具、Markdown 显示。
3. **质量基线稳定**：`bun run check` 全绿；KernBench mock reliability 通过；真实模型基线覆盖一次全量（16 个任务中 14 个真实模型 + 2 个 mock reliability，分开报告口径）。
4. **范围收敛**：`docs/upgrade/not-doing.md` 中明确不做/暂缓的功能没有偷跑进 1.0；内核 `@kern/ai` / `@kern/agent` 保持零运行时依赖、无插件注册表。
5. **发布收尾**：六个 `package.json` 版本升到 `1.0.0`（`kern -v` 显示 1.0.0）；README、architecture、upgrade/outline、not-doing、eval 文档同步；变更文档归档；打 tag `v1.0.0`。

## 2. 当前进度总览

| 领域 | 状态 | 当前进度 / 说明 |
| --- | --- | --- |
| `@kern/ai` | ✅ 完成 | `Message` / `Model` / `AssistantMessageEvent`、`EventStream`、OpenAI-compatible SSE Provider、faux Provider、JSON Schema 校验；0 运行时依赖 |
| `@kern/agent` | ✅ 完成 | `Agent`、`runAgentLoop` / `runAgentLoopContinue`、steer/followUp、并行/串行工具执行、hooks（before/after/transform/convert/queues）、abort、事件协议；0 运行时依赖 |
| `@kern/cli` 基础 harness | ✅ 完成 | 核心 4 工具（read/write/edit/bash）+ 可选工具组合、system prompt（多级 `AGENTS.md` + 扩展/Skills/todo 区段）、print/JSON 模式、流式输出（文本 / thinking）、`--max-turns`、SIGINT、模型配置与本地 LM Studio 自动探测 |
| 会话与上下文 | ✅ 完成 | SessionEntry v2 JSONL 树、compaction 自动/手动、`/compact` `/fork` `/branch` `/tree`、`--continue`、`--session`、custom entries、失败/中止消息不落盘 |
| TUI | ✅ 完成 | 流式对话、thinking 折叠、工具卡片、Overlay 滚动、双行状态栏、启动选择器、输入框历史/IME/视口/动画 + **最小 Markdown 渲染（E2）** + 扩展 confirm 确认浮层 |
| 扩展系统 | ✅ 完成 | `registerTool` / `on(event)` 聚合（before/after/context/session_start/turn_end/agent_end）/ `appendEntry` / `appendSystemPrompt` / `confirm` / `setStatus`；`protect-env` 示例；重复工具名拒绝；handler 异常隔离 |
| 工具与 Skills | ✅ 完成 | `@kern/tools`（glob/ls/grep/web_fetch/todo_write）默认接入 CLI；todo custom entry + 恢复注入；Skills 发现（`.kern/skills` 优先 `.agents/skills`）与 `/skill:`（print/TUI） |
| MCP | ✅ 完成 | `@kern/mcp` stdio JSON-RPC 客户端 + `AgentTool` 适配 + `.kern/mcp.json` 白名单；失败告警跳过、退出清理；不做 HTTP/resources 等 |
| SDK 导出 | ✅ 完成 | `@kern/cli` 补齐 `AgentSession` / `SessionManager` / extensions / skills / mcp / tools 导出；`@kern/tools` / `@kern/mcp` 独立导出；README 增加 SDK 用法片段 |
| 测试与评测 | ✅ 完成 | 415 条测试；KernBench v0 16 任务（13 dev + 3 holdout，6 quick，2 mock）与干净提交 `1760248` 重跑基线（16/16，真实模型 14/14 + mock 2/2） |
| 文档与教学 | ✅ 完成 | README、architecture、docs/evals、upgrade 路线、not-doing、D20、teaching/SVG 已补 1.0 导读与关键修正；基线已在干净提交 `1760248` 重跑，已打 tag `v1.0.0` |

## 3. 1.0 必须完成（Must-ship）

### 3.0 已完成、只需保持回归

- 三层内核与事件协议、Agent Loop、工具执行、会话/compaction/分支、`--continue` + `AGENTS.md` 向上注入、TUI 基础交互、print/JSON 流式输出、最小 ExtensionRunner、KernBench v0 评测集与基线。
- 现有 415 条测试与 `bun run check`（含 `eval:validate`）作为 1.0 回归门禁保留。

### 3.1 精简扩展系统（M4b-lite）

目标：学习**扩展如何通过回调组合接入循环而不污染内核**，同时覆盖个人日常安全需求。

必须做：

- `A1` 扩展 API 类型与注册时序收敛：`extensions/types.ts`；保持现有 `registerTool` / `onBeforeToolCall` / `setStatus` 兼容；明确扩展加载顺序；同名工具拒绝策略。
- `A2` 事件聚合与 hooks 链：`on(event, handler)` 至少支持 `before_tool_call` / `after_tool_call` / `context` / `session_start` / `turn_end` / `agent_end`；聚合为 `beforeToolCall` / `afterToolCall` / `transformContext`；handler 抛错不影响主循环（记 stderr 并继续，显式 block 除外）；context 变换不可变异原数组。
- `A4` `appendEntry` / `appendSystemPrompt`：扩展可写/读当前会话 `custom` entry（复用 M5b `CustomEntry`），`appendSystemPrompt` 在 system prompt 构造前注入；`/new` 后写入绑定到当前会话。
- `A6a` 示例扩展 `protect-env`：基于校验后的 `args` 拒绝 `write` / `edit` 修改 `.env` / `.env.*`（`.env.example` 规则写清）；`bash` 做保守提示性拦截并注明非安全边界。
- 轻量 `ctx.confirm`（A5-lite）：扩展调用 `ctx.confirm(title, detail) → Promise<boolean>`；TUI 用确认/取消浮层（Enter 允许，Esc/拒绝）；非交互 `-p` / `--json` 直接返回 `false` 并给出清晰 reason；**不做** `--permission` 策略矩阵、审计、确认队列。

1.0 不做：`A3` 扩展命令分发、`A6b` 完整审批扩展、`A6c` Git 快照、`A7` `--no-extensions`/builtin/开关矩阵、`A8` 大规模集成矩阵（详见 [not-doing.md](./not-doing.md)）。

### 3.2 `@kern/tools` 与 Skills（M4c-lite）

目标：学习**工具契约、独立工具包、prompt/上下文组装与技能渐进加载**，提升个人日常体验。

必须做：

- `B1` 新建 `packages/tools`（`@kern/tools`，`private: true`，零运行时依赖，仅 type import `@kern/agent`）；统一 `createXTool(cwd)` 工厂、共享路径解析 / 结果格式 helper。
- `B2` `glob` 与 `ls`：基于 Bun / Node 内置 API，支持基本路径、结果截断、错误信息清晰；不做穷举边界。
- `B3` 简化版 `grep`：优先使用系统 `rg`（参数数组、无 shell），不可用时回退 `node:fs` 递归 + 简单匹配；基本输出上限 / 超时 / `AbortSignal`。
- **`web_fetch`**：抓取 `http/https` URL，最小 HTML→可读文本转换，超时与响应大小上限；仅用于个人查资料，不做 SSRF/浏览器/复杂清洗。
- **`todo_write`**：维护会话级 todo 列表，写入 session `custom` entry（复用 M5b 能力），并在 system prompt / 上下文中提示当前未完成项；支持重启读回。
- CLI 默认接入这些新工具（system prompt 自动反映工具清单）；`--tools` 选择开关暂缓（列为可选）。
- `B5` Skills 发现：扫描项目 `.kern/skills/<name>/SKILL.md` 与兼容 `.agents/skills/<name>/SKILL.md`（可再加 `~/.kern/skills/`，但保持单一路径规则简单），手写 frontmatter 解析（name/description），system prompt 只注入技能清单 + 路径，不自动加载全文；坏 frontmatter 跳过并告警。
- `B6` `/skill:<name>`：TUI 斜杠命令把对应 `SKILL.md` 全文 + 参数拼成一条 user message 发送；未知技能给错误提示；print 模式可支持 `-p "/skill:name args"` 或明确提示仅 TUI；不把技能全文塞进 system prompt。

1.0 不做：`B4` `--tools` 选择开关（暂缓）、`B7` Prompt Templates、`B8` 其它可选工具（`git_diff` / `git_status` / 多来源矩阵等）。

### 3.3 极简 MCP 客户端（M6-lite）

目标：学习**外部工具协议如何通过 stdio JSON-RPC 接入 Agent**，支持第三方本地 MCP server。

必须做：

- `C1` 新建 `packages/mcp`（`@kern/mcp`，private、零运行时依赖）：`Bun.spawn` 启动 stdio server；NDJSON JSON-RPC 2.0；请求 id 关联；`initialize` → `notifications/initialized` → `tools/list` → `tools/call`；基本超时、错误返回与 `close()` 清理子进程。
- `C2` MCP tool → `AgentTool` 适配：`inputSchema` 作为 `parameters`（遵守现有 JSON Schema 子集，不支持字段给出诊断/降级），`content` 映射 `TextContent[]`，`isError`，`details` 保留原始结果，传递 `AbortSignal`。
- `C3` 最小接入：显式 `.kern/mcp.json` 白名单配置（server 名、command、args、env 可选）；启动时加载工具并合并进 CLI 工具列表；退出 / SIGINT 时清理子进程；`/tools` 或启动信息可看到来源；不做隐式发现。
- 一个仓库内 fixture server + 测试，覆盖 `tools/list`、`tools/call` 成功/失败/超时、退出清理。

1.0 不做：HTTP/SSE 传输、resources / prompts / sampling、自动重连/守护进程、多 server 复杂生命周期、MCP 市场/发现。

### 3.4 TUI / 输出体验

必须做：

- `E2` 最小 Markdown 渲染：TUI assistant 文本支持标题、粗体/斜体、行内代码、代码块、无序/有序列表、换行；手写轻量解析，零新依赖；流式增量渲染不闪烁；文本保持终端列宽内自动折行（不做丢内容截断）；支持 `--no-markdown` / `KERN_MARKDOWN=0` 关闭回退原始文本。
- **流式输出保持/确认**：print 模式文本与 thinking 流式、TUI 流式消费事件已实现，1.0 验收时确认 `-p` / `--json` / TUI 在长输出下工作正常；不新增终端渲染引擎。
- print mode 保持原始文本（避免破坏管道/JSON），Markdown 仅在 TUI 渲染。

1.0 不做：`E1` 斜杠命令自动补全、`E3` 运行时 `/model` 切换（需先改决策）、复杂主题/动画增强。

### 3.5 SDK 导出整理（D2）

- 审阅并补齐 `@kern/ai` / `@kern/agent` / `@kern/cli` 的公开导出（`AgentSession`、`SessionManager`、扩展类型等）；确保无循环依赖、独立脚本可以 import 各包完成一轮 prompt；README/文档给最小 SDK 用法片段。
- 1.0 不做：`D1` `--mode rpc`、`D3` 会话导出脚本（均为可选）。

### 3.6 1.0 发布收尾

- 新增/修改功能补主路径测试 + 1~2 个核心边界测试；不为企业级边界穷举。
- KernBench：新功能由单测 / CLI 集成测试覆盖；未扩充 16 任务集；mock reliability 2/2 可离线跑；真实模型 14/14 + mock 2/2 基线已在干净提交 `1760248`（`kernDirty=false`）重跑 16/16 并更新 `evals/baselines/kernbench-v0-deepseek-v4.1-flash.json`（run `20261231051433-deepseek-v4.1-flash`）。
- 文档同步：`README.md`（功能与命令、版本状态）、`docs/architecture.md`（新包/新工具/扩展 hooks/Skills/MCP/Markdown）、`docs/upgrade/outline.md` 与 `README.md`（状态改为 1.0 完成）、`docs/changes/` 归档各 change、`not-doing.md` 如遇边界调整同步。
- 版本与发布：六个 `package.json` 从 `0.2.0` 升到 `1.0.0`；`kern -v` 验证；`bun run format` / `format:check` / `check` 全绿；干净基线已在 `1760248` 重跑并更新；打 git tag `v1.0.0`（不推到 npm，六个包保持 `private`）。

## 4. 1.0 可选加分项（不阻塞发布）

时间允许再做，未完成不阻止 `v1.0.0`：

- `B4` `--tools` 工具选择开关（read/write/edit/bash/glob/grep/ls/web_fetch/todo_write 子集）
- `B7` Prompt Templates（`.kern/prompts/<name>.md`）
- `E1` TUI 斜杠自动补全
- `D3` 会话 Markdown 导出脚本
- `A5` 扩展 `ctx.confirm` 的 print/JSON 非交互策略开关（如 `--auto-approve` 等；当前 A5-lite 非交互直接拒绝）
- 轻量扩展命令分发 `A3`（仅当 Skills/扩展确实需要统一命令表时）

## 5. 明确不进 1.0

完整清单与理由见 [not-doing.md](./not-doing.md)，主要包括：

- 原生多协议 Provider、多 Agent 编排 / sub-agent / plan mode、OAuth / 模型目录、完整权限引擎、企业可观测/审计、云端多用户/Web/桌面、容器强沙箱、重试/fallback/路由；
- 扩展治理矩阵（`A6b/A6c/A7/A8`）、完整 MCP 协议面、E3 运行时模型切换、崩溃恢复/并发锁/多进程、大仓库索引/LSP、企业级测试/评测平台、Windows 跨平台与发布流水线。

## 6. 实现顺序建议

```text
1. A1 扩展类型/时序 → A2 hooks 聚合 → A4 appendEntry/appendSystemPrompt → A6a protect-env
2. B1 @kern/tools 骨架 → B2 glob/ls → B3 grep → web_fetch → todo_write
3. B5 Skills 发现 → B6 /skill:
4. E2 TUI Markdown 渲染
5. C1/C2/C3-lite MCP stdio 客户端 + fixture
6. A5-lite ctx.confirm（可与 A 组一起或稍后）
7. D2 SDK 导出整理
8. 补测试与 KernBench 冒烟任务 → 文档/版本/tag v1.0.0
```

依赖说明：`todo_write` 依赖 A4 的自定义 entry 接线；Skills `/skill:` 依赖 TUI 命令处理（可先做独立处理，不必先做完整 A3）；MCP 依赖扩展/工具合并策略（可直接在 CLI 接线，无需 A3）。每个跨文件/跨包切片开工前按 `spec-first` 写三层变更文档，纯函数小切片可走 dogfood。

## 7. 当前剩余工作清单（可勾选追踪）

- [x] A1 扩展 API 类型与注册时序
- [x] A2 事件聚合与 hooks 链
- [x] A4 `appendEntry` / `appendSystemPrompt`
- [x] A6a `protect-env` 示例扩展
- [x] A5-lite 轻量 `ctx.confirm` TUI 浮层
- [x] B1 `@kern/tools` 包骨架与契约
- [x] B2 `glob` / `ls`
- [x] B3 简化 `grep`
- [x] `web_fetch`
- [x] `todo_write`（含 custom entry + prompt 提示）
- [x] B5 Skills 发现
- [x] B6 `/skill:<name>`
- [x] E2 TUI Markdown 渲染
- [x] C1/C2/C3-lite MCP stdio 客户端 + fixture
- [x] D2 SDK 导出整理
- [x] 新功能测试 + KernBench 冒烟 + 基线重跑
- [x] README/architecture/upgrade 文档同步
- [x] 版本统一升 `1.0.0`、`kern -v` 验证
- [x] 提交后打 tag `v1.0.0`

# Proposal: Kern 1.0 必须功能（扩展 hooks / 工具与 Skills / MCP / TUI Markdown / SDK）

> change-id：`20261231-kern-1.0` · 日期：`2026-12-31` · 状态：已确认（按 [release-1.0.md](../../upgrade/release-1.0.md) 与用户授权开工）

## 背景与问题

按个人使用 + 学习多功能 Agent 核心原理的定位，1.0 需在现有内核（ai/agent/cli/tui、会话/compaction、TUI、KernBench）之上补齐高性价比学习与个人体验功能：精简扩展 hooks、工具包与 Skills、极简 MCP、TUI Markdown 渲染、轻量确认浮层与 SDK 导出整理；不做企业级边界（见 `docs/upgrade/not-doing.md`）。

## 目标与非目标

- 目标：
  - 扩展系统：类型与注册时序、事件钩子聚合、`appendEntry` / `appendSystemPrompt`、`protect-env` 示例、轻量 `ctx.confirm` TUI 浮层。
  - `@kern/tools`：`glob`、`ls`、简化 `grep`、`web_fetch`、`todo_write`；CLI 默认接线。
  - Skills：`.kern/skills` 与 `.agents/skills` 发现、frontmatter 解析、system prompt 技能清单、`/skill:<name>`。
  - `@kern/mcp`：stdio JSON-RPC 客户端（initialize/tools/list/tools/call）与 `AgentTool` 适配，`.kern/mcp.json` 白名单接入与退出清理。
  - TUI：最小 Markdown 渲染（零依赖、流式友好）。
  - SDK 导出整理（`@kern/cli` / `@kern/mcp` / `@kern/tools` 等）。
  - 不修改 `@kern/ai` / `@kern/agent` 内核协议；保持零运行时依赖（除 `@kern/tui` 既有依赖）。
- 非目标：
  - 不实现 `not-doing.md` 中列出的企业级能力、完整 MCP 协议面、扩展治理矩阵、运行时模型切换/RPC/autocomplete 等。
  - 不做 `--tools` 选择开关、Prompt Templates、Git 快照、完整权限策略矩阵。

## 影响面

- `packages/cli`：extensions、skills、mcp 接线、system prompt、interactive confirm、SDK exports。
- `packages/tools`（新增）：可选工具包。
- `packages/mcp`（新增）：MCP 客户端与适配器。
- `packages/tui`：Markdown 渲染组件/解析器、confirm 浮层视图。
- 根配置：`package.json` 脚本/依赖、`tsconfig.json` paths、文档索引。
- 文档：`docs/architecture.md`、`README.md`、`docs/upgrade/*`、`docs/changes/*`、`AGENTS.md`（如新增索引）。

## 验收标准

- `bun run check` 全绿（原有测试基线不回归 + 新增功能与 review 修复测试）。
- `bun run eval:validate` 通过；KernBench 可运行（必要时补新功能冒烟任务）。
- 新功能可实际冒烟：扩展 hooks/protect-env/confirm、glob/ls/grep/web_fetch/todo_write、Skills 与 `/skill:`、MCP fixture 工具调用与退出清理、TUI Markdown 渲染。
- `bun run eval -- --mock --split dev` 保持 2/2；真实基线按最终代码更新或保留可复现记录。

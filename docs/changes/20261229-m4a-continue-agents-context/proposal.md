# Proposal: M4a 会话实用化（`--continue` 与向上查找 `AGENTS.md`）

> change-id：`20261229-m4a-continue-agents-context` · 日期：`2026-12-29` · 状态：已确认（用户授权由 Agent 执行、主会话 review）

## 背景与问题

- 当前 `-p` 每次不带 `--session` 都会新建会话文件；用户要跨多次调用延续对话必须手动找到并传 `--session <file>`。`SessionManager.list(cwd)` 已在 M5b 实现，但 CLI 没有 `--continue` 入口。
- `loadContextFiles(cwd)` 只读取 `cwd/AGENTS.md`；在 monorepo 子目录工作时，仓库根目录的 `AGENTS.md` 不会被注入，项目规则丢失。

## 目标与非目标

- 目标：
  - `-c` / `--continue`：恢复当前工作目录最近一次有效会话（按 `SessionManager.list` 的 mtime 降序；header.cwd 匹配）；跳过损坏/空文件并 stderr 提示；无匹配时新建会话并在 stderr 提示；与 `--session` 同时传报错退出 1；显式 `--cwd` 时以该 cwd 为准；可配合 `-p` / TUI 使用。
  - `loadContextFiles(cwd)` 从 cwd 一路向上到文件系统根查找 `AGENTS.md`，收集非空文件，按「根目录 → 子目录 → cwd」顺序返回；每个文件仍由 `buildSystemPrompt` 渲染成独立 `<project_instructions path="...">` 块；显式 `contextFiles` 覆盖逻辑不变。
- 非目标（明确不做）：
  - 不做 `AGENTS.md` 内容合并/覆盖复杂规则（多文件按顺序全部注入，子目录在最后）。
  - 不做全局 `~/.kern/AGENTS.md` 或 token 预算截断（v1 由用户控制文件大小）。
  - 不改变 token footer（已实现）、不新增运行时依赖、不改 `@kern/ai` / `@kern/agent`。

## 方案选型

- `--continue` 复用 M5b 的 `SessionManager.list(cwd)`，在 `cli.ts` 组装：先校验与 `--session` 互斥，再在 cwd 下按 mtime 尝试 `SessionManager.open`，逐个跳过损坏文件；实现集中在 CLI 层，不改 `SessionManager` 既有格式。
- `AGENTS.md` 在 `system-prompt.ts` 的 `loadContextFiles` 内实现向上遍历（`resolve` + `dirname` 到根），返回数组；沿用现有 `buildSystemPrompt` 的多文件渲染。

## 影响面清单

- `packages/ai`：不涉及。
- `packages/agent`：不涉及。
- `packages/cli`：`src/system-prompt.ts`、`src/cli.ts`、`src/help.ts` 及对应测试 `system-prompt.test.ts`、`cli.test.ts`。
- 新增 workspace 包 / 插件：不涉及。
- 文档与索引：`README.md`、`docs/architecture.md`、`docs/upgrade/outline.md`、`docs/upgrade/README.md`、`docs/changes/README.md`、`.agents/memory/decisions.md`。

## 验收标准

- `bun run check` 全绿；新增测试覆盖：
  - `loadContextFiles` 向上收集多级 `AGENTS.md`、顺序为根→cwd、忽略空文件，`buildSystemPrompt` 包含多个 `project_instructions` 块。
  - `parseArgs` 支持 `-c` / `--continue`；`--continue` 与 `--session` 互斥报错。
  - 端到端：第一次 `-p` 建会话，第二次 `--continue -p` 复用同一文件且请求上下文包含首轮 user/assistant；无历史会话时新建并提示；损坏会话文件被跳过并提示；`--cwd` 指定目录时按该目录查找。

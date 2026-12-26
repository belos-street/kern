# Proposal: 交互 TUI 与最小扩展运行时

> change-id：`20261225-tui-interactive-mode` · 日期：`2026-12-25` · 状态：已确认（TUI 已实现，本目录为按 spec-first 规则事后归档补录）

## 背景与问题

Kern 此前只有非交互的 print / JSON 输出模式：一次调用只处理一条 prompt，看不到流式思考过程、工具执行卡片、Token / 缓存 / 上下文占用；也没有扩展机制，无法在不污染内核的前提下注册自定义工具或拦截危险调用。

需要补齐一个**交互式 TUI 层**与**最小扩展宿主**，同时守住「`@kern/ai`、`@kern/agent` 内核极小、扩展与 UI 放外层」的红线。

## 目标与非目标

- 目标：
  - 新增独立 workspace 包 `@kern/tui`，基于 React Ink 提供纯 props 驱动的视图组件（消息流、思考折叠块、工具卡片、加载 Spinner、双行状态栏、输入框）。
  - 在 `packages/cli` 实现 `InteractiveController` 与 `interactive-mode`：TTY 下挂载 TUI，非 TTY 自动回落 print；支持运行中回车 steer 插话、Esc/Ctrl+C 中断、斜杠命令（`/help` `/thinking` `/plugins` `/tools` `/new` `/exit`）。
  - 在 `packages/cli` 实现最小 `ExtensionRunner` + 文件加载器：支持 `registerTool` / `onBeforeToolCall` / `setStatus`，扩展来源为 `<cwd>/.kern/extensions/` 自动发现与 `--extension <path>` 显式指定，对 print / JSON / TUI 三模式统一生效。
  - 用 dogfooding 方式完成外围切片（本地 Qwen 写实现、强模型写测试契约与集成）并回填规则。
- 非目标（明确不做，防止范围蔓延）：
  - 不做 compaction / 分支 fork / `--continue` 恢复的完整会话演进；
  - 不做 MCP、Skills、主题、多 Provider、RPC；
  - 不自研终端字符网格渲染器，不把 React/Ink 依赖带进 `ai` / `agent` / `cli` 的非交互路径；
  - 不引入 Chalk / ink-spinner 等额外运行时依赖（Ink 已内置视觉能力）。

## 方案选型

| 方案 | 说明 | 权衡 |
| --- | --- | --- |
| **A. React Ink（选定）** | `packages/tui` 引入 `ink` + `react`，纯组件由 props 驱动，`cli` 只依赖 `@kern/tui` | 成熟生态（Claude Code / Gemini CLI 同款）、声明式布局迭代快；代价是 TUI 包有运行时依赖，但被隔离在独立 workspace 包内 |
| B. 自研 ANSI / 照搬 pi-tui | 零依赖手写光标控制、中文宽字符、差分重绘 | 学习成本集中在终端渲染算法而非 Agent 架构，不是本项目核心目标；本次未采用 |
| C. Ink + 额外美化包（chalk 等） | 在 TUI 中再引入 Chalk / ink-spinner | 不必要：Ink 内部已依赖 `chalk` 且 `<Text color/dimColor/italic>` 已覆盖需求；直接用原始 ANSI 还可能干扰宽度计算 |

推荐 A：把视图复杂度隔离在 `@kern/tui`，内核零污染；加载动画用约 30 行零依赖 `Spinner` 自研实现。

## 影响面清单（精确到 monorepo 包）

- `packages/ai`：不涉及。
- `packages/agent`：不涉及（0 改动，`AgentLoopConfig` 未新增字段）。
- `packages/cli`：
  - 新增 `src/interactive/{adapter,stats-provider,controller}.ts` 与 `src/modes/interactive-mode.ts`；
  - 新增 `src/extensions/{runner,loader}.ts`；
  - 修改 `src/cli.ts`（`-i/--interactive`、`--extension`、TTY 默认进入交互、组合 `beforeToolCall` 护栏与扩展拦截）、`src/index.ts`；
  - 新增配套测试。
- 新增 workspace 包 / 插件：`packages/tui`（`@kern/tui`），仅依赖 `ink` + `react`（dev 依赖 `@types/react`、`ink-testing-library`）；被 `@kern/cli` 以 `workspace:*` 依赖；不依赖 `@kern/cli`、`@kern/agent`、`@kern/ai`。
- 文档与索引：`README.md`、`docs/architecture.md`、`docs/assets/architecture.svg`、`docs/upgrade/tui.md`、`examples/extensions/hello-status.ts`、`.agents/memory/decisions.md`（D10~D12）、`.agents/rules/layer-boundaries.md`、本变更目录。

## 验收标准

- `bun run check` 全绿（typecheck + lint + format:check + test）；当前 173 条测试通过。
- `packages/tui` 无 `@kern/cli` / `@kern/agent` / `@kern/ai` import；`ai` / `agent` 保持 0 运行时依赖。
- 真实 PTY 端到端（本地 LM Studio `qwen/qwen4-35b-a3b` + `examples/extensions/hello-status.ts`）：
  - 状态栏显示模型名、`CH—`、`hello-ext: ready`；
  - `/plugins` 面板列出扩展名与工具，Esc 可关闭；
  - 本地模型在 TUI 内调用扩展工具 `get_current_time` 并渲染 `✓ get_current_time`；
  - `/exit` 干净退出，退出码 `0`。

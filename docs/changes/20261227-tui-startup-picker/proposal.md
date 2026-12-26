# Proposal: TUI 启动时 GUI 模型与思考档位选择器（Radio）

> change-id：`20261227-tui-startup-picker` · 日期：`2026-12-27` · 状态：已确认

## 背景与问题

- 启动时切换本地模型目前需要记参数：`kern -tui --local --reasoning-effort high`；用户希望在进入 TUI 前用图形化（Radio 单选列表）方式选择模型与思考档位。
- 用户已明确：**只做启动时选择器，不做 TUI 聊天内运行时热切换**（不改 `Agent.setModel`、不做 `/model`、不改会话格式）。
- Ink 8 没有内置 Radio 组件，且项目保持 0 运行时依赖，需要自绘一个轻量的 `◉ / ○` 单选组件。

## 目标与非目标

- 目标：
  - 新增 `--choose` 启动参数：`kern -tui --choose` 在进入 TUI 前展示 Ink 启动选择页。
  - 模型 Radio 组：`默认模型`（按现有 `--model` / `.env` 解析，如 `deepseek-flash`）与 `本地模型`（按 `--local` 规则解析，默认 `qwen/qwen4-35b-a3b`），每项展示模型 id、端点与上下文窗口摘要。
  - 思考档位 Radio 组：`默认`（不发送 `reasoning_effort`）、`off`、`low`、`medium`、`high`、`xhigh`；初始值来自 `--reasoning-effort` / `KERN_REASONING_EFFORT`，否则为 `默认`。
  - 键盘交互：`↑/↓` 在当前分组内循环移动；`Tab`（及 `←/→`）切换分组；`Enter` 确认并进入 TUI；`Esc` 或 `Ctrl+C` 取消退出（退出码 0，不创建会话文件）。
  - 确认后使用所选模型配置、上下文窗口与思考档位创建会话并进入现有交互 TUI；状态栏显示所选模型/上下文/思考档位。
- 非目标（明确不做，防止范围蔓延）：
  - 不做聊天内 `/model` 或 `/effort` 运行时热切换。
  - 不记住上次选择（不新增配置文件/持久化状态）；需要默认值仍用 `.env` / `--local` / 环境变量。
  - 不新增运行时依赖，不改 `@kern/ai` / `@kern/agent` 协议与循环，不改会话 JSONL 格式。
  - `--choose` 不用于 `-p` / `--json` / `--list-models` 等非交互模式。

## 方案选型

| 方案 | 说明 | 权衡 |
| --- | --- | --- |
| **A. 启动前独立 Ink 选择页 + 纯 props Radio 组件（选定）** | `@kern/tui` 提供 `StartupPicker` 与 `mountStartupPicker`；`@kern/cli` 在创建会话前 await 选择结果 | 不动 agent/会话格式；复用 Ink；组件可独立用 ink-testing-library 测试；仅启动时生效 |
| B. 聊天内 `/model` 弹出选择器 | 复用 overlay 列表热切换 | 需 `Agent.setModel`、多端点 Provider 路由、会话持久化，复杂且用户明确不做 |
| C. 仅命令行参数 | 维持 `--local` / `--reasoning-effort` | 无 GUI 交互，不满足本次诉求 |

## 影响面清单（精确到 monorepo 包）

- `packages/ai`：不涉及。
- `packages/agent`：不涉及。
- `packages/cli`：`cli.ts` 增加 `--choose` 解析/校验、默认/本地两套模型配置与上下文窗口解析、在创建会话前挂载选择器并按结果继续；`cli.test.ts` 补参数与校验测试。
- `packages/tui`：
  - 新增 `src/components/startup-picker.tsx`（纯 props + 内部选择状态，`◉/○` Radio 样式）与 `startup-picker.test.tsx`。
  - `src/mount.ts` 新增 `mountStartupPicker()`（封装 Ink `render`、返回选择结果或 `null`）。
  - `src/index.ts` 导出组件与挂载函数类型。
- 新增 workspace 包 / 插件：不涉及。
- 文档与索引：`README.md`、`docs/architecture.md`、`AGENTS.md`、`docs/changes/README.md`、本变更目录。

## 验收标准

- `StartupPicker` 组件测试全绿：初始选中项与焦点、`↑/↓` 循环移动、`Tab`/`←/→` 切换分组、`Enter` 返回 `{ modelId, reasoningEffort? }`、`Esc`/`Ctrl+C` 触发取消、`默认` 档位返回 `reasoningEffort: undefined`。
- `--choose` 参数校验：与 `-p` / `--json` / `--list-models` 同用报错退出 1；非 TTY 报错退出 1 并提示改用 `--local`；`--choose --help` 帮助包含说明。
- 真实 PTY 验证：`kern -tui --choose` 显示 Radio 选择页；`↓` 切到本地模型、`Tab` 切到思考档位、`↓` 选 `off`、`Enter` 后进入 TUI 且状态栏显示 `qwen/qwen4-35b-a3b`、`/499k`、`思考 off`；`Esc` 取消退出 0 且不产生会话文件。
- 取消选择不创建会话文件；`--local --choose` 初始选中本地模型；`--reasoning-effort high --choose` 初始选中 `high`。
- `bun run format`、`bun run format:check`、`bun run check` 全绿。

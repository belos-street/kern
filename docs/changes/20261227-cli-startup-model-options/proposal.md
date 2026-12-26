# Proposal: 启动时模型切换与思考参数（CLI / TUI）

> change-id：`20261227-cli-startup-model-options` · 日期：`2026-12-27` · 状态：已确认

## 背景与问题

- 默认 `.env` 使用云端 `deepseek-flash`，本地模型需要手动拼 `--base-url http://127.0.0.1:1234/v1 --model qwen/qwen4-35b-a3b --no-api-key`，启动切换不够顺手。
- 模型思考强度与是否开启思考目前没有启动参数：`@kern/ai` 的 `StreamOptions` 没有 `reasoningEffort`，OpenAI-compatible Provider 也不发送 `reasoning_effort`；TUI 只有 `/thinking` 控制思考块展示折叠，不能控制模型是否思考/思考强度。
- 用户已明确：**不做运行时模型切换**（不做 `/model` 选择器、不改 `Agent.setModel`、不改会话格式），启动时能切换即可。

## 目标与非目标

- 目标：
  - 新增 `--local` 启动快捷开关：一键切到本地 LM Studio（读取 `LOCAL_BASE_URL` / `LOCAL_MODEL`，默认 `http://127.0.0.1:1234/v1` / `qwen/qwen4-35b-a3b`），且不向 localhost 发送云端 `OPENAI_API_KEY`。
  - 新增 `--reasoning-effort <off|low|medium|high|xhigh>` 与 `KERN_REASONING_EFFORT`，启动时设置模型思考强度；`off` 表示关闭模型思考；未指定时保持模型/端点默认行为。
  - OpenAI-compatible Provider 在设置了 `reasoningEffort` 时向请求体发送 `reasoning_effort`。
  - TUI 状态栏在显式设置思考档位时显示当前档位（如 `思考 high`），未设置时不显示，避免影响现有布局。
- 非目标（明确不做，防止范围蔓延）：
  - 不做 `/model` 运行中切换、模型选择弹窗、`Agent.setModel`、会话 `model_change` 持久化。
  - 不新增模型配置文件/多 profile 系统；切换模型仍靠启动参数或环境变量。
  - 不改 `--thinking`（print 模式展示思考流）与 `/thinking`（TUI 思考块折叠显示）的既有语义。
  - 不改 `@kern/agent` 循环与内核协议；不改会话 JSONL 格式。

## 方案选型

| 方案 | 说明 | 权衡 |
| --- | --- | --- |
| **A. 启动参数 + StreamOptions 透传（选定）** | `--local` 解析端点/模型；`--reasoning-effort` 写入 `StreamOptions.reasoningEffort`，Provider 发 `reasoning_effort`；CLI 用 `streamFn` 包装注入，不改 agent | 改动小、无运行时状态，覆盖 TUI/print/JSON 三种模式；重启 CLI 才切换模型 |
| B. 运行时 `/model` + `/effort` + Agent.setModel | TUI 内热切换模型与思考档位 | 需改 `@kern/agent`、会话持久化、Provider 多配置路由与选择器交互，复杂且用户明确不需要 |
| C. 只加环境变量，不加 CLI 参数 | 通过 `KERN_REASONING_EFFORT` 等控制 | 发现性与体验差，不满足 `kern -tui --local` 快捷启动诉求 |

## 影响面清单（精确到 monorepo 包）

- `packages/ai`：`types.ts` 增加 `ReasoningEffort` 与 `StreamOptions.reasoningEffort`；`providers/openai-compatible.ts` 在请求体写入 `reasoning_effort`；补 Provider 测试。
- `packages/agent`：不涉及（CLI 通过既有 `streamFn` 包装注入选项，不改 `agent-loop`）。
- `packages/cli`：`cli.ts` 增加 `--local`、`--reasoning-effort` 解析/环境变量/优先级与 `streamFn` 注入；`interactive/controller.ts` 与 `modes/interactive-mode.ts` 把档位传给 footer；补 CLI/controller 测试。
- `packages/tui`：`types.ts` 的 `StatusFooterProps` 增加可选 `reasoningEffort`；`components/status-footer.tsx` 在设置时显示档位；补组件测试。
- 新增 workspace 包 / 插件：不涉及。
- 文档与索引：`README.md`、`docs/architecture.md`、`AGENTS.md`（常用命令示例）、本变更目录与 `docs/changes/README.md`。

## 验收标准

- `kern -tui --local` 能直接连本地 LM Studio（不发送 Authorization 头），状态栏显示 `qwen/qwen4-35b-a3b` 与实际加载上下文（当前 `/499k`）。
- `--model` / `--base-url` / `--api-key` 仍可覆盖 `--local` 默认值；`--local` 不读取云端 `OPENAI_API_KEY`。
- `--reasoning-effort high` / `off` 与 `KERN_REASONING_EFFORT` 生效且 CLI 参数优先；非法值报错退出 1；未设置时请求体不包含 `reasoning_effort`。
- OpenAI-compatible Provider 测试验证请求体在有/无 `reasoningEffort` 时分别包含/不包含 `reasoning_effort`。
- TUI 状态栏仅在显式设置档位时显示 `思考 <level>`，未设置时保持现有两行布局与测试不变。
- `bun run format`、`bun run format:check`、`bun run check` 全绿；真实 PTY 验证 `kern -tui --local`、`--reasoning-effort` 展示与请求体。

# 变更文档目录（docs/changes/）

当需求命中 `.agents/rules/spec-first.md` 闸门时，在这里按 change-id 建子目录存放三层变更文档：

```text
docs/changes/<YYYYMMDD-kebab主题>/
├── proposal.md   # 为什么做、目标/非目标、方案权衡、影响面、验收标准
├── design.md     # 怎么做、层边界符合性、涉及文件、文档同步点、风险
└── tasks.md      # 按依赖拆解的实现任务与验收点
```

## 约定

- **change-id 格式**：`YYYYMMDD-<kebab主题>`，如 `20261225-tui-render`。
- **模板**：复制 `docs/templates/change/` 下的三个文件并替换占位符。
- **状态流转**：`proposal.md` 头部「状态」先写 `草稿`，用户确认后改为 `已确认` 再动 `packages/` 代码。
- **归档原则**：变更完成后文档保留在本目录不删除，作为决策与演进历史；架构事实仍同步维护在 `docs/architecture.md`。
- **机器校验（可选）**：执行一次 `git config core.hooksPath .githooks` 即可启用 `commit-msg` 校验；也可以在 CI 或手动用 `bun scripts/check-spec-first.mjs <提交信息文件>` 校验。

已归档变更：

- `20261225-tui-interactive-mode/`：交互 TUI（`@kern/tui`）、`InteractiveController` 与最小扩展运行时（`ExtensionRunner`）。
- `20261225-tui-error-boundary-layout/`：TUI 上层消费模型错误提示、JSON 模式错误退出码、`packages/tui/src` 目录分层。
- `20261226-tui-ux-polish/`：输入框长文本单行横向视口与光标锚点、Spinner 迁移 Ink `useAnimation`、Overlay 面板高度限制与上下键滚动。
- `20261227-cli-startup-model-options/`：启动时 `--local` 模型切换、`--reasoning-effort` / `KERN_REASONING_EFFORT` 思考强度透传与 TUI 状态栏思考档位展示。
- `20261227-tui-startup-picker/`：`kern -tui --choose` 启动时 Ink Radio 选择页（模型 + 思考档位），确认后进入 TUI、取消不建会话。
- `20261229-m5b-compaction-branch/`：M5b 上下文压缩（compaction）与会话分支：SessionEntry v2（compaction/custom/opaque unknown）、`buildMessages` 摘要重建、自动/手动压缩、`/compact` `/fork` `/branch` `/tree`、`SessionManager.fork/list`。
- `20261229-m4a-continue-agents-context/`：M4a 会话实用化：`-c` / `--continue` 恢复当前目录最近会话（损坏跳过/互斥/无历史新建提示）、`AGENTS.md` 从 cwd 向上到根收集并按根→cwd 注入 system prompt。
- `20261229-agent-tool-execution-split/`：拆分 `@kern/agent` 工具执行子系统为同目录内部模块 `tool-execution.ts`（保持扁平目录、公开 API 与行为不变）。
- `20261229-agent-evals/`：KernBench Agent 能力评测集 v0：根目录 `evals/` 黑盒 runner、本地 auth proxy、mock provider、沙箱与隐藏 verify、16 个种子任务（13 dev + 3 holdout / 6 quick）与首份基线。
- `20261231-kern-1.0/`：Kern 1.0 必须功能：精简扩展 hooks / `protect-env` / 轻量 confirm、`@kern/tools`（glob/ls/grep/web_fetch/todo_write）+ Skills + `/skill:`、`@kern/mcp` 最小 stdio MCP、TUI Markdown 渲染、SDK 导出整理与 1.0.0 版本收尾。

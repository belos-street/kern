# Tasks: TUI 启动时 GUI 模型与思考档位选择器（Radio）

> change-id：`20261227-tui-startup-picker` · 按依赖排序；每项完成后勾选，最后走 verification 规则自检。

- [x] **任务 1：StartupPicker 纯 props 组件（dogfood 切片）**
  - 涉及包与文件：`packages/tui/src/components/startup-picker.tsx`、`startup-picker.test.tsx`
  - 验收点：强模型写测试契约；本地 Qwen 写实现；组件测试覆盖初始态、上下键循环、Tab/左右切换分组、Enter 返回结果、Esc/Ctrl+C 取消、默认档位不返回 `reasoningEffort`
- [x] **任务 2：TUI 挂载封装与导出**
  - 涉及包与文件：`packages/tui/src/mount.ts`、`packages/tui/src/index.ts`
  - 验收点：`mountStartupPicker` 显式 `interactive: true`、只结算一次并 unmount；导出类型完整
- [x] **任务 3：CLI `--choose` 解析、校验与选择流程**
  - 涉及包与文件：`packages/cli/src/cli.ts`、`cli.test.ts`
  - 验收点：`--choose` 参数校验（与 `-p`/`--json`/`--list-models` 冲突、非 TTY 报错）；在创建会话前挂载选择器；取消不建会话文件；确认后按选择结果创建会话并透传 `reasoningEffort`
- [x] **任务 4：文档、验收与 PTY 验证**
  - 涉及文件：`README.md`、`docs/architecture.md`、`AGENTS.md`、`docs/changes/README.md`、本变更三层文档
  - 验收点：`bun run format`、`bun run format:check`、`bun run check` 全绿；真实 PTY 验证 `kern -tui --choose` 用 `↓`/`Tab`/`↓`/`Enter` 选本地模型 + `off` 后状态栏显示 `qwen/qwen4-35b-a3b`、`/499k`、`思考 off`；`Esc` 取消退出 0 且无会话文件；临时文件清理

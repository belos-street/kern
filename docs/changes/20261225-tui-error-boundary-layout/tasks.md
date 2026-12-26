# Tasks: TUI 模型错误展示与目录分层

> change-id：`20261225-tui-error-boundary-layout` · 按依赖排序；每项完成后勾选，最后走 verification 规则自检。

- [x] **任务 1：TUI 控制器展示模型错误**
  - 涉及包与文件：`packages/cli/src/interactive/controller.ts`、`packages/cli/src/interactive/controller.test.ts`
  - 验收点：不可达 / faux error 时 overlay 展示原始错误、模型 id 与端点提示，空 assistant 占位移除；部分流式内容失败保留内容；aborted 不弹错误
- [x] **任务 2：JSON 模式错误退出码**
  - 涉及包与文件：`packages/cli/src/print-mode.ts`、`packages/cli/src/print-mode.test.ts`
  - 验收点：JSON 模式模型失败 stdout 仍为事件流、stderr 不重复输出、退出码 1；aborted 退出码 130
- [x] **任务 3：TUI 源码目录分层**
  - 涉及包与文件：`packages/tui/src/components/*`、`packages/tui/src/state/*`、`packages/tui/src/index.ts`、`packages/tui/src/mount.ts`
  - 验收点：组件与测试移入 `components/`，reducer 与测试移入 `state/`；所有 import / 导出 / 测试路径更新；组件行为不变
- [x] **任务 4：文档同步与验证**
  - 涉及文件：`README.md`、`docs/architecture.md`、`docs/changes/README.md`、`docs/changes/20261225-tui-interactive-mode/design.md`
  - 验收点：运行 `bun run format`、`bun run format:check`、`bun run check` 全绿；不可达端点真实控制器冒烟确认错误 overlay 出现

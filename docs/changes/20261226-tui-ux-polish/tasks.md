# Tasks: TUI 交互体验打磨（长输入视口 / Spinner 统一动画 / Overlay 滚动）

> change-id：`20261226-tui-ux-polish` · 按依赖排序；每项完成后勾选，最后走 verification 规则自检。

- [x] **任务 1：Spinner 迁移 `useAnimation`（dogfood 切片 A）**
  - 涉及包与文件：`packages/tui/src/components/spinner.tsx`、`spinner.test.tsx`
  - 验收点：强模型写测试契约；本地模型实现；`bun test packages/tui/src/components/spinner.test.tsx` 全绿且实现不再使用 `setInterval`
- [x] **任务 2：输入框单行横向视口与光标（dogfood 切片 B）**
  - 涉及包与文件：`packages/tui/src/state/editor-input-layout.ts`、`editor-input.tsx`、对应测试
  - 验收点：纯函数边界单测与长输入组件测试全绿；PTY 验证长输入时边框保持单行且光标在可见文本末尾
- [x] **任务 3：Overlay 高度与滚动（dogfood 切片 C + 强模型集成）**
  - 涉及包与文件：`packages/tui/src/state/overlay-scroll.ts`、`components/overlay-panel.tsx`、`app.tsx`、`index.ts`、对应测试
  - 验收点：滚动纯函数与组件测试全绿；`App` 集成后上下键滚动 overlay 不触发输入历史；PTY 验证长 overlay 限制高度并可滚动
- [x] **任务 4：验收与规则回填**
  - 涉及文件：`docs/architecture.md`、`README.md`、`docs/changes/README.md`、`.agents/memory/decisions.md`（如需）
  - 验收点：`bun run format`、`bun run format:check`、`bun run check` 全绿；记录本轮 dogfood 数据与暴露问题

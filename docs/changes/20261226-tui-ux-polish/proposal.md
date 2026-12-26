# Proposal: TUI 交互体验打磨（长输入视口 / Spinner 统一动画 / Overlay 滚动）

> change-id：`20261226-tui-ux-polish` · 日期：`2026-12-26` · 状态：已确认

## 背景与问题

- `EditorInput` 目前按单行计算光标位置（`cursorX` 直接累加完整输入宽度、`cursorY` 固定首行），输入超过终端宽度折行后，光标会停在第一行且 `x` 可能越界，破坏输入法与光标锚点。
- `Spinner` 自建 `setInterval(80ms)`，与输入框聚焦动画（Ink `useAnimation`）各自计时，未复用 Ink 的共享动画调度器与渲染节流。
- `App` 中 overlay 面板直接全量渲染 `overlay.lines`，`/tools`、`/plugins` 或长错误提示在条目较多时会把输入框和状态栏顶出屏幕，且无法滚动查看。

## 目标与非目标

- 目标：
  - 输入框采用单行横向视口：超宽时只显示尾部窗口（带 `…` 前缀提示），光标始终锚定在可见文本末尾，提交仍使用完整输入值。
  - `Spinner` 改用 Ink 内置 `useAnimation`，保持现有 props 与渲染行为不变。
  - 新增 `OverlayPanel`：按终端行数限制可见行数（上限 12 行），内容超出时显示 `↑↓ 滚动 x-y/n` 提示并支持上下键滚动；overlay 切换时重置滚动位置。
- 非目标（明确不做，防止范围蔓延）：
  - 不改输入框为多行编辑，不增加左右光标移动/行内编辑。
  - 不改 `@kern/ai` / `@kern/agent` / `@kern/cli` 契约，不新增运行时依赖。
  - 不改 overlay 的关闭逻辑（仍由 `App` 的 `Esc` 处理）与输入框在 overlay 打开时的可输入行为。

## 方案选型

| 方案 | 说明 | 权衡 |
| --- | --- | --- |
| **A. 单行横向视口 + 独立 OverlayPanel（选定）** | 纯函数计算可见尾部窗口与滚动偏移；overlay 独立组件持有滚动状态 | 保持布局稳定、单行输入模型简单；纯函数可单测，组件可独立测试 |
| B. 输入框多行折行 + 计算折行光标 | 输入框随内容变高，按显示宽度计算光标行列 | 更接近多行编辑器，但需处理宽字符折行、长文本顶出状态栏，复杂度高 |
| C. overlay 仅截断不滚动 | 超出部分显示省略提示 | 实现最简单，但 `/tools` 等长列表无法查看全部内容 |

## 影响面清单（精确到 monorepo 包）

- `packages/ai`：不涉及。
- `packages/agent`：不涉及。
- `packages/cli`：不涉及。
- `packages/tui`：
  - 新增 `src/state/editor-input-layout.ts`、`src/state/overlay-scroll.ts`（纯函数 + 单测）。
  - 修改 `src/components/editor-input.tsx`（接入单行视口与光标计算）。
  - 修改 `src/components/spinner.tsx`（迁移到 `useAnimation`）。
  - 新增 `src/components/overlay-panel.tsx`（含组件测试），修改 `src/components/app.tsx` 接入并避免滚动按键触发输入历史，`src/index.ts` 导出新组件。
  - 新增/更新对应测试文件。
- 新增 workspace 包 / 插件：不涉及。
- 文档与索引：`docs/architecture.md`、`README.md`、本变更目录与 `docs/changes/README.md`。

## 验收标准

- `fitEditorInputValue` 边界单测全绿（恰好容纳、截断、宽字符、`maxWidth <= 0`、空字符串）；组件测试验证长输入保持单行、显示 `…` + 尾部窗口且提交完整值。
- `Spinner` 测试全绿（帧循环、动态 props 更新），实现中不再出现 `setInterval`。
- `overlay-scroll` 单测与 `OverlayPanel` 组件测试全绿（可见行上限、上下键滚动、边界 clamp、overlay 切换重置、不可滚动时不显示提示）。
- `App` 集成后 overlay 内上下键滚动不会触发输入框历史召回。
- `bun run format`、`bun run format:check`、`bun run check` 全绿；真实 PTY 验证长输入光标位置、Spinner 动画与 overlay 滚动布局。

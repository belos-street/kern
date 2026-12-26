# Design: TUI 交互体验打磨（长输入视口 / Spinner 统一动画 / Overlay 滚动）

> change-id：`20261226-tui-ux-polish` · 日期：`2026-12-26`

## 技术设计

### 1. 输入框单行横向视口

新增纯函数模块 `packages/tui/src/state/editor-input-layout.ts`：

```ts
export interface EditorInputViewport {
  text: string
  isTruncated: boolean
}

export function fitEditorInputValue(value: string, maxWidth: number): EditorInputViewport
```

规则：

- `value === ''` → `{ text: '', isTruncated: false }`（无论 `maxWidth` 为何值）。
- `Bun.stringWidth(value) <= maxWidth` → 原样返回 `{ text: value, isTruncated: false }`。
- 否则截断：`maxWidth <= 0` 返回 `{ text: '', isTruncated: true }`；否则保留 1 列 `…` 前缀，剩余预算 `maxWidth - 1` 从尾部按 code point 累加 `Bun.stringWidth`，取最长可容纳后缀（宽字符不拆分）。
- 返回的 `text` 显示宽度不超过 `maxWidth`。

`EditorInput` 接入：

- `useBoxMetrics` 额外取 `clientWidth`（已扣除左右边框，未扣 padding）。
- `availableWidth = Math.max(0, clientWidth - PADDING_X * 2 - Bun.stringWidth(INPUT_PREFIX))`。
- 渲染非空输入时使用 `fitEditorInputValue(state.value, availableWidth).text`；placeholder 分支不变。
- 光标：`cursorX = left + BORDER_WIDTH + PADDING_X + Bun.stringWidth(INPUT_PREFIX) + Bun.stringWidth(viewport.text)`，`cursorY = top + BORDER_WIDTH`。
- 提交、历史、粘贴换行、disabled 逻辑与聚焦动画保持原样。

### 2. Spinner 迁移 `useAnimation`

`packages/tui/src/components/spinner.tsx`：

- 删除 `useEffect` + `setInterval` + `useState`。
- 使用 `const { frame } = useAnimation({ interval: intervalMs })`，字符取 `frames[frame % frames.length] ?? ''`。
- `SPINNER_FRAMES`、`SpinnerProps`、默认值（80ms、yellow）与输出文本格式不变。

### 3. Overlay 面板高度与滚动

新增纯函数模块 `packages/tui/src/state/overlay-scroll.ts`：

```ts
export const OVERLAY_MAX_VISIBLE_LINES = 12
export const OVERLAY_RESERVED_ROWS = 11

export function computeOverlayMaxVisibleLines(terminalRows: number): number
export function clampOverlayOffset(offset: number, lineCount: number, maxVisibleLines: number): number
export function truncateOverlayLine(line: string, maxWidth: number): string
```

- `computeOverlayMaxVisibleLines`：`Math.max(1, Math.min(12, Math.floor(terminalRows) - 11))`；overlay 自身（边距 1 + 边框 2 + 标题 1 + 滚动提示 1）、输入框 3 行与状态栏 3 行合计固定占 11 行，确保可滚动时也不把输入框/状态栏顶出屏幕。
- `clampOverlayOffset`：`visible = Math.max(1, maxVisibleLines)`，`maxOffset = Math.max(0, lineCount - visible)`，返回 `Math.min(Math.max(0, offset), maxOffset)`。
- `truncateOverlayLine`：宽度足够原样返回；`maxWidth <= 0` 返回 `''`；否则按 code point 取最长可容纳前缀（宽字符不拆分），末尾补 1 列 `…`，保证每行只占 1 个视觉行。

新增组件 `packages/tui/src/components/overlay-panel.tsx`：

```ts
export interface OverlayPanelProps {
  overlay: OverlayViewModel
  maxVisibleLines?: number
}
```

- `useWindowSize()` 获取终端行数；未显式传 `maxVisibleLines` 时用 `computeOverlayMaxVisibleLines(rows)`，否则用 `Math.max(1, maxVisibleLines)`。
- 内部 `offset` 状态；`useEffect(() => setOffset(0), [overlay])` 在 overlay 变化时重置。
- 渲染 `safeOffset = clampOverlayOffset(offset, lines.length, visibleCount)` 起的 `visibleCount` 行。
- 内容区可用宽度 `lineMaxWidth = Math.max(1, windowSize.columns - 4)`（扣除左右边框 2 与 paddingX 2）；标题、每行正文与滚动提示都经 `truncateOverlayLine` 截断到该宽度，避免自动折行把面板撑高。
- 仅当 `lines.length > visibleCount` 时显示 dim 提示行：`↑↓ 滚动 <start>-<end>/<total>`。
- `useInput`：`key.upArrow` / `key.downArrow` 通过函数式更新滚动 1 行并 clamp，其余按键忽略。
- 面板边框样式保持原 `App` 中的 `round` + `magenta` + `paddingX={1}` + `marginTop={1}`。

`App` 接入：

- 用 `<OverlayPanel overlay={props.overlay} />` 替换原内联 overlay JSX。
- 给 `EditorInput` 传 `history={props.overlay ? [] : props.history}`，避免 overlay 打开时上下键滚动同时触发输入框历史召回；输入框仍可正常输入。
- `index.ts` 导出 `OverlayPanel` 与 `OverlayPanelProps`。

## 层边界符合性说明

- 依赖方向是否符合 `cli → agent → ai`？是。全部改动仅在 `@kern/tui` 内，`@kern/ai` / `@kern/agent` / `@kern/cli` 零改动；`@kern/tui` 仍不 import `@kern/cli`。
- 扩展是否放在 `cli` 或独立包而非污染 `agent` / `ai`？是，本次不涉及扩展。
- 新增了哪些 `AgentLoopConfig` 字段？无。
- 新增运行时依赖？无（仅使用已安装的 `ink` / `react` 与内置 `Bun.stringWidth`）。

## 涉及文件清单

- 新增：
  - `packages/tui/src/state/editor-input-layout.ts`
  - `packages/tui/src/state/editor-input-layout.test.ts`
  - `packages/tui/src/state/overlay-scroll.ts`
  - `packages/tui/src/state/overlay-scroll.test.ts`
  - `packages/tui/src/components/overlay-panel.tsx`
  - `packages/tui/src/components/overlay-panel.test.tsx`
- 修改：
  - `packages/tui/src/components/editor-input.tsx`
  - `packages/tui/src/components/editor-input.test.tsx`
  - `packages/tui/src/components/spinner.tsx`
  - `packages/tui/src/components/spinner.test.tsx`
  - `packages/tui/src/components/app.tsx`
  - `packages/tui/src/components/app.test.tsx`
  - `packages/tui/src/index.ts`
  - `docs/architecture.md`、`README.md`、`docs/changes/README.md`
- 删除：无。

## 与既有文档和协议的关系

- `docs/architecture.md`：同步输入框单行视口、Spinner 共享动画与 OverlayPanel 滚动说明。
- Session JSONL 兼容：不涉及。
- README 与 `docs/teaching/`：README 更新 TUI 交互说明；教学文档不涉及。

## 风险与已知坑

- `ink-testing-library` 的 stdout 固定 100 列、无颜色，组件测试用显示文本与行数断言，真实光标位置由 PTY 验收。
- `useWindowSize` 在测试环境行数可能回退到 24 或真实终端行数，`App` 集成测试不写死具体可见行数，只用可滚动区间断言；`OverlayPanel` 组件测试显式传 `maxVisibleLines`。
- overlay 打开时 `OverlayPanel` 与 `EditorInput` 都会收到上下键事件，需在 `App` 侧传空 `history` 避免历史召回副作用。
- 本地模型分片实现：纯函数 + 单组件走 dogfood 流程，`App` 集成接线与测试契约由强模型负责。

# Design: TUI 启动时 GUI 模型与思考档位选择器（Radio）

> change-id：`20261227-tui-startup-picker` · 日期：`2026-12-27`

## 技术设计

### 1. `@kern/tui`：StartupPicker 组件

新增 `packages/tui/src/components/startup-picker.tsx`（单文件纯 props 组件，内部只管理选择状态；不 import `@kern/cli`）。

```ts
import type { ReasoningEffort } from '../types.ts'

export interface StartupPickerModelOption {
  /** 选项稳定标识（cli 侧用 'default' | 'local'） */
  id: string
  /** 展示用模型 id，如 deepseek-flash / qwen/qwen4-35b-a3b */
  label: string
  /** 展示用摘要，如 https://api.deepseek.com · ctx 1049k */
  detail: string
}

export interface StartupPickerResult {
  modelId: string
  reasoningEffort?: ReasoningEffort
}

export interface StartupPickerProps {
  models: StartupPickerModelOption[]
  initialModelId: string
  initialReasoningEffort?: ReasoningEffort
  onConfirm: (result: StartupPickerResult) => void
  onCancel: () => void
}
```

思考档位选项固定顺序（内部常量，可导出供测试/复用）：

```ts
export const STARTUP_PICKER_EFFORTS: Array<{ value: ReasoningEffort | undefined; label: string }> = [
  { value: undefined, label: '默认（不发送 reasoning_effort）' },
  { value: 'off', label: 'off（关闭模型思考）' },
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
  { value: 'xhigh', label: 'xhigh' }
]
```

交互与状态：

- `selectedModelIndex` 初始为 `models` 中 `id === initialModelId` 的下标，找不到时回退 0。
- `selectedEffortIndex` 初始为 `STARTUP_PICKER_EFFORTS` 中 `value === initialReasoningEffort` 的下标，找不到时回退 0（默认）。
- `focus: 'model' | 'effort'` 初始 `'model'`。
- `useInput`（始终 active）：
  - `key.upArrow` / `key.downArrow`：当前聚焦分组内循环移动（首项按上回到末项，末项按下回到首项）。
  - `key.tab`：在 `'model'` / `'effort'` 间切换；`key.leftArrow` 聚焦 `'model'`，`key.rightArrow` 聚焦 `'effort'`。
  - `key.return`：调用 `onConfirm({ modelId: models[selectedModelIndex].id, ...(effort !== undefined ? { reasoningEffort: effort } : {}) })`。
  - `key.escape` 或 `(key.ctrl && input === 'c')`：调用 `onCancel()`。
- 视图（Ink Box/Text，单行不折行，超宽用 `truncateOverlayLine` 截断到 `columns - 6`）：
  - 外框 `borderStyle="round" borderColor="cyanBright" paddingX={2} paddingY={1}`。
  - 标题：`Kern 启动配置`（bold cyanBright）。
  - 分组标题：聚焦分组前缀 `▸ ` 且 `color="cyanBright"`，未聚焦分组前缀两个空格；文本分别为 `模型` 与 `思考档位`。
  - 选项行：`◉`（选中，cyanBright）或 `○`（未选中） + 空格 + label + 两空格 + dimColor 的 detail（模型组）；思考档位行只有 `◉/○` + label。
  - 底部提示行（dimColor）：`↑↓ 选择 · Tab 切换分组 · Enter 开始 · Esc 退出`。

### 2. `@kern/tui`：mountStartupPicker

`packages/tui/src/mount.ts` 新增：

```ts
export interface StartupPickerMountOptions {
  models: StartupPickerModelOption[]
  initialModelId: string
  initialReasoningEffort?: ReasoningEffort
}

export function mountStartupPicker(
  options: StartupPickerMountOptions
): Promise<StartupPickerResult | null>
```

- 内部 `render(createElement(StartupPicker, { ...options, onConfirm, onCancel }), { exitOnCtrlC: false, interactive: true })`（与 `mountTuiApp` 相同原因：绕过 Ink 的 CI 非交互缓存分支）。
- `onConfirm(result)` → unmount 并 resolve `result`；`onCancel()` → unmount 并 resolve `null`；只结算一次。
- `index.ts` 导出 `StartupPicker`、`mountStartupPicker` 与相关类型。

### 3. `@kern/cli`：`--choose` 启动流程

`CliArgs` 新增 `choose: boolean`，解析 `--choose`；`--help` 增加说明。

校验（`main` 中，创建会话之前）：

- `--choose` 与 `-p` / `--json` / `--mode`（非交互）/ `--list-models` 同用 → `stderr` 报错并返回 1。
- `--choose` 且 `!process.stdin.isTTY || !process.stdout.isTTY` → 报错提示「`--choose` 需要交互终端（TTY），非交互环境请改用 `--local` / `--model` / `--reasoning-effort`」并返回 1。

模型配置构建（复用 `model-config.ts` 现有纯函数）：

- 默认配置：`resolveConnectionConfig({ local: false, model?, baseUrl?, apiKey?, noApiKey }, envSubset)`。
- 本地配置：`resolveConnectionConfig({ local: true, ...同上报错/覆盖项 }, envSubset)`。
- 上下文窗口：把现有解析链抽成 `resolveModelContextWindow(connection, explicitContextWindow)`（`--context-window` > `KERN_CONTEXT_WINDOW` > `detectLocalModelContextWindow` > `resolveKnownModelContextWindow` > `128000`），分别计算两份配置的上下文窗口。
- 选项列表：
  - `{ id: 'default', label: defaultConnection.modelId, detail: `${defaultConnection.baseUrl} · ctx ${round(ctx/1000)}k` }`
  - `{ id: 'local', label: localConnection.modelId, detail: `${localConnection.baseUrl} · ctx ${round(ctx/1000)}k` }`
- 初始模型：`args.local ? 'local' : 'default'`。
- 初始思考档位：`args.reasoningEffort ?? parseReasoningEffortEnv(process.env.KERN_REASONING_EFFORT)`。

执行流程：

1. 若 `args.listModels`：使用默认配置直接返回（不进入选择器）。
2. 若 `args.choose`：`await mountStartupPicker(...)`；结果为 `null`（Esc/Ctrl+C）→ 返回 0，此时尚未创建会话文件/扩展/Provider。
3. 按结果选中的 `modelId`（选项 id）取出对应连接配置与上下文窗口；`reasoningEffort` 取结果值（`默认` 即 undefined）。
4. 若未传 `--choose`：保持现有流程，使用默认配置与启动参数/环境变量解析结果。
5. 之后沿用现有会话创建、扩展加载、Provider/Model/AgentSession 构造与 `runInteractiveMode`（把最终 `reasoningEffort` 传给 footer 展示）。

### 4. 文档同步

- `README.md`：CLI 选项表增加 `--choose`；方式 C 示例增加 `kern -tui --choose`；TUI 章节说明启动选择器交互键位。
- `docs/architecture.md`：CLI 参数列表与启动流程补充 `--choose` 选择器；TUI 组件列表增加 `startup-picker.tsx` 与 `mountStartupPicker`。
- `AGENTS.md`：常用命令补充 `kern -tui --choose`。
- `docs/changes/README.md`：归档本变更。

## 层边界符合性说明

- 依赖方向是否符合 `cli → agent → ai`？是。`@kern/tui` 新增纯视图组件与 Ink 挂载封装，不 import `@kern/cli`；`@kern/cli` 只调用 `mountStartupPicker` 并传入纯数据；`@kern/ai` / `@kern/agent` 零改动。
- 扩展是否放在 `cli` 或独立包而非污染 `agent` / `ai`？是。
- 新增了哪些 `AgentLoopConfig` 字段？无。
- 新增运行时依赖？无。

## 涉及文件清单

- 新增：
  - `packages/tui/src/components/startup-picker.tsx`
  - `packages/tui/src/components/startup-picker.test.tsx`
- 修改：
  - `packages/tui/src/mount.ts`
  - `packages/tui/src/index.ts`
  - `packages/tui/src/types.ts`（若需要共享 `ReasoningEffort` 类型；已有）
  - `packages/cli/src/cli.ts`
  - `packages/cli/src/cli.test.ts`
  - `README.md`、`docs/architecture.md`、`AGENTS.md`、`docs/changes/README.md`
  - 本变更目录三层文档
- 删除：无。

## 与既有文档和协议的关系

- 复用 `ReasoningEffort`、`resolveConnectionConfig`、`resolveKnownModelContextWindow`、`detectLocalModelContextWindow` 与 `--local` 语义；不新增协议字段。
- 选择结果只影响本次进程启动配置，不写入会话 JSONL；`--session` 恢复行为不变。

## 风险与已知坑

- Ink 8 的 CI 环境变量陷阱：`mountStartupPicker` 必须显式传 `interactive: true`，否则在 `CI=true` 的真实终端中不会实时渲染。
- 选择器取消/确认回调可能被按键重复触发：`mountStartupPicker` 需用 settled 标志保证只 resolve 一次并 unmount。
- `--choose` 必须在 `SessionManager.create(cwd)` 之前完成选择，确保取消时不创建会话文件。
- `ink-testing-library` 无颜色输出，组件测试用 `◉/○`、`▸` 前缀与文本断言焦点/选中；真实交互与颜色由 PTY 验收。
- 本地模型上下文探测有 500ms 超时；LM Studio 未启动时本地选项回退 `128000`，但不阻塞进入选择器。
- 按 dogfood 流程：`StartupPicker` 作为单个纯 props UI 组件切片，由强模型写测试契约、本地 Qwen 写实现；`mount.ts`、CLI 流程与集成测试由强模型负责。

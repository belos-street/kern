# Design: 交互 TUI 与最小扩展运行时

> change-id：`20261225-tui-interactive-mode` · 日期：`2026-12-25`

## 技术设计

### 1. 数据流与分层

```
AgentSession（cli）
  ├─ AgentEvent 流 ──► InteractiveController（纯 TS，无 React 依赖）
  │                       ├─ applyAgentEvent 归约 ──► ChatViewState / ChatBlock[]
  │                       ├─ stats-provider 纯函数 ──► Token / CH / 上下文占比
  │                       └─ 视图状态 ──► AppProps ──► @kern/tui 组件（props 驱动）
  ├─ 键盘输入（EditorInput）──► reduceEditorKey 纯函数 ──► onSubmit
  │     ├─ 空闲：session.prompt(text)
  │     └─ 运行中：agent.steer(userMsg)
  └─ Esc / Ctrl+C ──► controller.abort() ──► session.abort()
```

- `packages/tui` 是纯视图包：不 import `@kern/cli`，只依赖 `ink`、`react`；`cli` 通过 `@kern/tui` 的 `mountTuiApp` 挂载，不直接 import `react` / `ink`。
- `editor-input-reducer.ts` 把按键逻辑（回车、退格、历史上下键、粘贴换行拆分、修饰键忽略）抽成纯函数 `reduceEditorKey(state, input, key, history)`；`editor-input.tsx` 仅用 `stateRef` 镜像最新状态并调用 `reduceEditorKey`，避免同 tick 粘贴「文字+\r」读到旧闭包值。
- `spinner.tsx` 用零依赖 `setInterval` 驱动盲文帧序列（`SPINNER_FRAMES`，默认 `DEFAULT_SPINNER_INTERVAL_MS = 80`），用于 `App` 运行状态行与 `ChatView` 运行中工具卡片。

### 2. 视图模型与关键契约

- `ViewBlock = thinking | text | tool`；`ChatEntry = user | assistant(blocks)`；`ThinkingMode = 'auto' | 'expand' | 'hide'`。
- `StatusFooterProps` 与 `ChatViewProps` 统一定义在 `packages/tui/src/types.ts`，避免 `types.ts` 反向从组件文件 import 类型。
- `StatusFooter` 两行结构：第 1 行 `↑输入 ↓输出 [R缓存读取] CH命中率|CH— ctx 占比/窗口` + 模型名；第 2 行 `cwd (git 分支) · 扩展 N 个 · 扩展自报状态`。上下文阈值 `>70%` 警告色、`>90%` 错误色（`CONTEXT_WARN_PERCENT = 70`、`CONTEXT_DANGER_PERCENT = 90`）。
- `ThinkingBlock` 折叠态显示 `▸ 已思考 Xs · N 字（Tab 展开）`，展开态显示内容（空文本占位 `…`）。

### 3. 扩展运行时

- `ExtensionRunner`（`packages/cli/src/extensions/runner.ts`）保存在 `cli` 层：
  - `ExtensionAPI`：`registerTool(tool)`、`onBeforeToolCall(handler)`、`setStatus(key, text | undefined)`；
  - `load()` 串行执行扩展 factory；`runBeforeToolCall` 按注册顺序短路首个 `block: true`，可选透传 `terminate`；
  - `getLoadedExtensions()` / `getTools()` / `getStatuses()` 返回防御性拷贝。
- `loader.ts`：自动发现 `<cwd>/.kern/extensions/` 下非 `.test.` 的 `.ts/.tsx/.js/.mjs`（按文件名排序），并支持可重复 `--extension <path>`。
- `cli.ts` 在 `agentOptions.beforeToolCall` 中先执行 `--max-turns` 护栏（`turnCount > maxTurns` 时 `block + terminate`），再调用 `runner.runBeforeToolCall`；扩展工具并入内置工具列表，print / JSON / TUI 三种模式共享同一机制。

### 4. Ink 8 实测注意事项（已写入代码注释与架构文档）

1. `CI=true` 时 Ink 默认判定非交互，界面只在退出时一次性输出 → `mountTuiApp` 显式传 `interactive: true`（上层已做 TTY 门槛）。
2. 同一批到达的 `"/plugins\r"` 被 Ink 合并成单个 `input`（`key.return=false`）→ `reduceEditorKey` 按 `\r`/`\n` 拆分提交。
3. `main()` 返回后残留 handle 导致进程不退出 → CLI 入口 `import.meta.main` 显式 `process.exit(exitCode)`；`mountTuiApp` 传 `exitOnCtrlC: false` 走自己的中断/退出逻辑。

## 层边界符合性说明

- 依赖方向是否符合 `cli → agent → ai`？是。新增 `cli → tui` 单向依赖（`@kern/tui` 不依赖任何其他 `@kern/*` 包），`ai` / `agent` 未改动、运行时依赖仍为 0。
- 扩展是否放在 `cli` 或独立包而非污染 `agent` / `ai`？是。`ExtensionRunner` 与 loader 都在 `packages/cli/src/extensions/`，通过 `beforeToolCall` 与工具列表注入；循环内无插件注册表。
- 新增了哪些 `AgentLoopConfig` 字段？无。

## 涉及文件清单

- 新增（`packages/tui`，后续在 `20261225-tui-error-boundary-layout` 中按职责分到 `components/` 与 `state/`）：
  - `packages/tui/package.json`
  - `packages/tui/src/components/{app,chat-view,editor-input,spinner,status-footer,thinking-block}.tsx`
  - `packages/tui/src/state/editor-input-reducer.ts`、`packages/tui/src/{index,mount,test-utils,types}.ts`
  - `packages/tui/src/components/{app,editor-input,spinner,status-footer,thinking-block}.test.tsx`、`packages/tui/src/state/editor-input-reducer.test.ts`
- 新增（`packages/cli`）：
  - `packages/cli/src/interactive/{adapter,stats-provider,controller}.ts` + 测试
  - `packages/cli/src/modes/interactive-mode.ts`
  - `packages/cli/src/extensions/{runner,loader}.ts` + 测试
  - `examples/extensions/hello-status.ts`
- 修改（`packages/cli` / 根配置）：
  - `packages/cli/src/cli.ts`、`packages/cli/src/cli.test.ts`、`packages/cli/src/index.ts`、`packages/cli/package.json`
  - `tsconfig.json`（`jsx: react-jsx`、`paths.@kern/tui`）、`bun.lock`
- 文档：
  - `README.md`、`docs/architecture.md`、`docs/assets/architecture.svg`、`docs/upgrade/tui.md`、`.agents/memory/decisions.md`、`.agents/rules/layer-boundaries.md`、`docs/changes/20261225-tui-interactive-mode/*`

## 与既有文档和协议的关系

- `docs/architecture.md`：新增 4.6 节记录 TUI / 扩展契约、包依赖、Ink 8 踩坑结论；更新 4.5 节 CLI 参数与 monorepo 包清单；更新对照表。
- Session JSONL 兼容：未改 `SessionEntry` 结构；TUI 复用 `AgentSession` 的持久化机制，历史会话可直接用 `--session` 恢复。
- README 与 `docs/teaching/`：README 增补 TUI 与扩展用法及懒加载动画说明；教学章节不需要改核心概念。

## 风险与已知坑

- 参见 `.agents/memory/decisions.md`：D10（React Ink 选型与依赖隔离）、D11（dogfooding 护栏与 `--max-turns` 语义）、D12（强模型写测试契约 + 本地模型写实现的分工经验）。
- 本地模型缓存字段差异：LM Studio 的 Qwen 不返回 `prompt_tokens_details.cached_tokens`，状态栏显示 `CH—` 而非 `0%`；DeepSeek 返回 `cached_tokens` / `prompt_cache_hit_tokens`，可正常显示 `CH%`。
- 测试时序：Ink 渲染异步，测试用 `waitFor` 轮询等待条件，不再用固定 `setTimeout` 猜渲染时机。
- 真实 PTY 才能暴露的问题（`CI=true`、粘贴合并、退出句柄）已通过独立 PTY 端到端脚本验证；单元测试之外保留了真实命令行冒烟证据。

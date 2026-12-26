# Proposal: TUI 模型错误展示与目录分层

> change-id：`20261225-tui-error-boundary-layout` · 日期：`2026-12-25` · 状态：已确认

## 背景与问题

- 模型端点不可达（在线模型断网、本地模型未启动）时，Provider 按事件流契约把网络 / HTTP / SSE 错误编码为 `AssistantMessage { stopReason: 'error', errorMessage }` 与 `error` 事件，不向调用方 throw。
- print 模式已消费该错误并输出到 stderr、返回退出码 1；但 TUI 的 `InteractiveController` 没有处理 assistant 的 `errorMessage`，界面只留下空 assistant 占位、Spinner 消失，没有任何错误提示。
- `--json` 模式在事件回调开头提前 return，未记录错误状态，模型失败时退出码仍为 0。
- `packages/tui/src` 目前 17 个文件全部平铺，视图组件、纯状态逻辑、挂载入口、共享类型与测试辅助混在一起，和 `packages/cli/src` 的分组风格不一致。

## 目标与非目标

- 目标：
  - 上层 TUI 控制器把模型错误转成用户可见的错误提示，并清理连接失败时产生的空 assistant 占位；已有部分流式内容时保留内容并提示错误。
  - JSON 模式在模型失败时返回退出码 1，同时保持 stdout 只输出事件 JSONL。
  - `packages/tui/src` 按职责拆分为 `components/`（组件 + 就近测试）与 `state/`（纯状态逻辑 + 测试），根目录保留入口、挂载、类型与测试工具。
- 非目标（明确不做，防止范围蔓延）：
  - 不让 Provider 或 Agent 循环 throw，不改 `@kern/ai` / `@kern/agent` 的错误编码契约。
  - 不做启动时连通性预检（拖慢启动且易误报）。
  - 不引入请求连接超时、重试策略等网络层能力。
  - 不引入新的运行时依赖。

## 方案选型

| 方案 | 说明 | 权衡 |
| --- | --- | --- |
| **A. 上层消费 errorMessage（选定）** | Provider 保持「不 throw、错误进事件流」；`InteractiveController` 在 `message_end` 检测 `stopReason === 'error'`，复用现有 overlay 展示错误与排查提示 | 符合 PI 事件流与状态机契约，不污染核心层；改动集中在上层 |
| B. 让 Provider 连接失败时 throw | 由调用方 try/catch 处理 | 会破坏流式事件已发送部分内容时的状态一致性，且与现有 `error` 事件路径重复 |
| C. 启动时预检 `/models` | 进入 TUI 前先探测端点 | 启动变慢、本地服务可能稍后启动、增加误报与额外请求 |

TUI 目录采用一层职责分组，不做深层嵌套：`components/` 放 Ink 组件与测试，`state/` 放 `editor-input-reducer.ts` 与测试，其余文件留在根目录。

## 影响面清单（精确到 monorepo 包）

- `packages/ai`：不涉及（Provider 错误契约保持不变）。
- `packages/agent`：不涉及（循环与事件流保持不变）。
- `packages/cli`：
  - 修改 `src/interactive/controller.ts` 与 `src/interactive/controller.test.ts`：消费模型错误、展示 overlay、清理空占位，并补正常 / 错误 / 部分流式失败测试。
  - 修改 `src/print-mode.ts` 与 `src/print-mode.test.ts`：JSON 模式记录错误 / 中止状态并返回对应退出码，补测试。
- 新增 workspace 包 / 插件：不涉及。
- `packages/tui`：文件移动与 import 路径更新，无行为变更：
  - `src/components/`：`app.tsx`、`app.test.tsx`、`chat-view.tsx`、`editor-input.tsx`、`editor-input.test.tsx`、`spinner.tsx`、`spinner.test.tsx`、`status-footer.tsx`、`status-footer.test.tsx`、`thinking-block.tsx`、`thinking-block.test.tsx`。
  - `src/state/`：`editor-input-reducer.ts`、`editor-input-reducer.test.ts`。
  - 根目录保留 `index.ts`、`mount.ts`、`types.ts`、`test-utils.ts`。
- 文档与索引：`README.md`、`docs/architecture.md`、`docs/changes/README.md`、本变更目录。

## 验收标准

- 模拟不可达本地端点（如 `http://127.0.0.1:1/v1`）时，TUI 控制器视图状态：`overlay` 包含原始错误、模型 id 与端点提示，空 assistant 占位被移除，`isStreaming` 为 `false`。
- 流式输出部分文本后发生错误时，已生成的文本块保留，并显示错误 overlay。
- 用户主动中止（`aborted`）不显示错误 overlay。
- JSON 模式模型失败：stdout 仍为逐行 JSON 事件，stderr 不重复输出，退出码为 1；中止退出码为 130。
- `packages/tui/src` 分层完成，所有 import / 导出路径同步；`bun run format`、`bun run format:check` 与 `bun run check` 全绿。

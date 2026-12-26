# Design: TUI 模型错误展示与目录分层

> change-id：`20261225-tui-error-boundary-layout` · 日期：`2026-12-25`

## 技术设计

### 1. 模型错误的上层消费

错误链路保持既有契约：

```text
Provider（不 throw）
  └─ error event + AssistantMessage{ stopReason:'error', errorMessage }
       └─ AgentLoop: message_start → message_end → turn_end → agent_end
            ├─ print-mode（text/json）：记录错误并返回退出码
            └─ InteractiveController：message_end 检测错误 → overlay 展示
```

`InteractiveController.handleEvent()` 对 assistant 的 `message_end` 单独分支：

- `stopReason === 'error'` 时调用错误处理：先按原逻辑归约块状态（把 streaming thinking 置为 done），保持 immutability。
- 若归约后 `blocks.length === 0`（例如连接被拒绝、还没发出任何内容），移除该条空 assistant 占位并清空 `currentGroup` / `activeAssistantIndex`；若已有部分内容则保留条目。
- 复用现有 `OverlayViewModel` 展示：
  - 标题：`模型请求失败 · <model.id>`
  - 第一行：原始 `errorMessage`（缺省 `模型返回了未知错误`）
  - 第二行：`模型：<model.id> · 端点：<model.baseUrl 或 未配置>`
  - 第三行：`请检查网络连接、API Key，或确认本地模型服务已启动。`
- `stopReason === 'aborted'` 不显示错误 overlay，保持用户主动中止的安静行为。
- `submit()` 现有 `try/catch` 保留，继续兜底 `streamFn` 同步抛错或 `session.prompt` 异常。

### 2. JSON 模式退出码

`runPrintMode` 的事件订阅去掉 JSON 模式的提前 return：

- JSON 模式仍只向 stdout 逐行输出事件（不输出思考文本 / 工具摘要）。
- 所有模式共享 `message_end` 状态记录：`aborted` 标记中止，`errorMessage` 记录错误。
- 结束时：text 模式错误写入 stderr `Error: ...`；JSON 模式错误已包含在事件流中，不重复写 stderr，但返回退出码 1；`aborted` 返回 130。

### 3. `packages/tui/src` 目录分层

```text
packages/tui/src/
├── components/
│   ├── app.tsx / app.test.tsx
│   ├── chat-view.tsx
│   ├── editor-input.tsx / editor-input.test.tsx
│   ├── spinner.tsx / spinner.test.tsx
│   ├── status-footer.tsx / status-footer.test.tsx
│   └── thinking-block.tsx / thinking-block.test.tsx
├── state/
│   └── editor-input-reducer.ts / editor-input-reducer.test.ts
├── index.ts
├── mount.ts
├── types.ts
└── test-utils.ts
```

- `components/` 内的相对 import 指向同目录组件；跨层引用 `../types.ts`、`../state/editor-input-reducer.ts`、`../test-utils.ts`。
- `index.ts` 对外导出路径更新到 `./components/*`，包入口与外部调用方（`@kern/cli`）无需改动。
- 纯移动、不改组件行为，用 `git mv` 保留历史。

## 层边界符合性说明

- 依赖方向是否符合 `cli → agent → ai`？是。`@kern/ai`、`@kern/agent` 零改动；TUI 仍是纯视图包，不依赖其他 `@kern/*` 包。
- 扩展是否放在 `cli` 或独立包而非污染 `agent` / `ai`？是，本次不涉及扩展。
- 新增了哪些 `AgentLoopConfig` 字段？无。

## 涉及文件清单

- 修改：
  - `packages/cli/src/interactive/controller.ts`
  - `packages/cli/src/interactive/controller.test.ts`
  - `packages/cli/src/print-mode.ts`
  - `packages/cli/src/print-mode.test.ts`
  - `packages/tui/src/index.ts`、`packages/tui/src/mount.ts`
  - `README.md`、`docs/architecture.md`、`docs/changes/README.md`
  - 变更文档：`docs/changes/20261225-tui-interactive-mode/design.md`（TUI 文件清单路径同步）、本目录三层文档
- 移动：
  - 6 个组件及其测试 → `packages/tui/src/components/`
  - `editor-input-reducer.ts` 及其测试 → `packages/tui/src/state/`
- 新增：本变更目录 `proposal.md` / `design.md` / `tasks.md`
- 删除：无（仅移动）

## 与既有文档和协议的关系

- `docs/architecture.md`：更新 TUI 文件路径与模型错误展示契约。
- Session JSONL 兼容：未改会话结构；错误 assistant 消息仍不落盘。
- README 与 `docs/teaching/`：README 更新 Spinner 路径与错误提示说明；教学文档不涉及。

## 风险与已知坑

- Ink 测试是异步渲染：控制器单测直接断言 `getViewState()`，不依赖 Ink 渲染；组件测试继续使用 `waitFor`。
- 流式部分内容后出错：`message_end` 归约要保留既有 blocks，只移除真正空白的 assistant 占位。
- 文件移动在 macOS 大小写不敏感文件系统上执行，移动前后需全量 grep 相对 import 与文档引用，避免漏改。

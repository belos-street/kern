# Design: 拆分 `@kern/agent` 工具执行子系统

> change-id：`20261229-agent-tool-execution-split` · 日期：`2026-12-29`

## 技术设计

### 1. 模块划分

```text
packages/agent/src/
  types.ts            公共契约（新增共享类型 AgentEventSink）
  agent-loop.ts       循环编排：agentLoop / agentLoopContinue、runAgentLoop / runAgentLoopContinue、runLoop、streamAssistantResponse
  tool-execution.ts   内部工具执行子系统（不从包入口导出）
  agent.ts            Agent 类（不动）
  index.ts            包入口（不动）
```

`tool-execution.ts` 承载原 `agent-loop.ts` 第 302 行之后的全部工具执行逻辑：

- `executeToolCalls`（对外供 `runLoop` 调用）与 `failToolCallsFromTruncatedMessage`：串行 / 并行调度、截断回退。
- `prepareToolCall` / `executePreparedToolCall` / `finalizeExecutedToolCall`：参数校验、`beforeToolCall` / `afterToolCall` 钩子。
- `createUpdateEmitter`、`createErrorToolResult`、`createToolResultMessage`、`shouldTerminateToolBatch`、`emitToolExecutionStart` / `emitToolExecutionEnd` / `emitMessage` 等内部 helper 与类型。

只导出 `agent-loop.ts` 需要的 `executeToolCalls`、`failToolCallsFromTruncatedMessage`；`index.ts` 不新增 `export * from './tool-execution.ts'`，避免内部 helper 变成包公共 API。

### 2. 类型与导入关系

- `AgentEventSink` 从 `agent-loop.ts` 移到 `types.ts`（共享契约类型），`agent-loop.ts` 与 `tool-execution.ts` 均从 `./types.ts` 导入，避免模块循环依赖。
- 包入口 `index.ts` 原本通过 `export * from './types.ts'` + `export * from './agent-loop.ts'` 导出 `AgentEventSink`，迁移后仍从 `types.ts` 导出，符号名与类型不变。
- 导入方向：`agent-loop.ts → tool-execution.ts → types.ts`，`tool-execution.ts → @kern/ai`；无环、无新增依赖。
- 目录保持扁平：仅在文件数形成独立领域（如 `ai/providers/`、`cli/tools/`）时才加子目录，本包不新增目录。

### 3. 行为不变约束

- 函数体、事件发射顺序、并发策略、钩子调用顺序、错误文案与截断逻辑均原样迁移。
- `agent-loop.test.ts` / `agent.test.ts` 不改动，作为行为回归基线。

## 层边界符合性说明

- 依赖方向是否符合 `cli → agent → ai`？是，未新增或改变任何包依赖。
- 扩展是否放在 `cli` 或独立包而非污染 `agent` / `ai`？是，本次仅为 `agent` 内部文件拆分，不引入插件 / 扩展机制。
- 新增了哪些 `AgentLoopConfig` 字段？无。

## 涉及文件清单

- 修改：`packages/agent/src/agent-loop.ts`、`packages/agent/src/types.ts`。
- 新增：`packages/agent/src/tool-execution.ts`、`docs/changes/20261229-agent-tool-execution-split/{proposal,design,tasks}.md`。
- 删除：无。
- 文档同步：`README.md`（包文件表）、`docs/architecture.md`（3.2 工具执行位置与 PI 对照说明）、`docs/changes/README.md`（归档索引）、`.agents/memory/decisions.md`（D18）。

## 与既有文档和协议的关系

- `docs/architecture.md`：3.2 仍以 `agent-loop.ts` 为主描述循环，补充工具执行细节位于 `src/tool-execution.ts`；PI 对照表注明其为 `agent-loop.ts` 的内部拆分。
- Session JSONL 兼容：不涉及，会话格式无变化。
- README 与 `docs/teaching/`：README 包文件表新增 `tool-execution.ts` 行并调整 `agent-loop.ts` 职责描述；教学文档无引用，不需要改动。

## 风险与已知坑

- 纯移动代码仍可能因复制遗漏导致行为差异：以现有 `agent-loop.test.ts` / `agent.test.ts` 全量通过为准，并人工核对 diff 只包含迁移、导入调整与导出关键字。
- `AgentEventSink` 定义位置变化会影响直接 deep import `./agent-loop.ts` 的代码；仓库内仅 `agent-loop.ts` 自身使用，包公开入口 `@kern/agent` 导出不变，按仓库约定不承诺子路径导入。
- 不新增子目录，避免与 `@kern/cli` 的 `src/tools/`（具体工具实现）混淆。

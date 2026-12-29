# Tasks: 拆分 `@kern/agent` 工具执行子系统

> change-id：`20261229-agent-tool-execution-split` · 按依赖排序；每项完成后勾选，最后走 verification 规则自检。

- [x] **任务 1：落地三层变更文档**
  - 涉及文件：`docs/changes/20261229-agent-tool-execution-split/{proposal,design,tasks}.md`
  - 验收点：proposal 状态为已确认；影响面、文件清单与验收标准明确。
- [x] **任务 2：抽出 `tool-execution.ts`**
  - 涉及包与文件：`packages/agent/src/tool-execution.ts`（新增）、`packages/agent/src/agent-loop.ts`
  - 验收点：工具执行函数与 helper 原样迁入新模块；`agent-loop.ts` 仅保留循环 / 流式响应职责并通过导入调用 `executeToolCalls`、`failToolCallsFromTruncatedMessage`。
- [x] **任务 3：迁移共享类型 `AgentEventSink`**
  - 涉及文件：`packages/agent/src/types.ts`、`packages/agent/src/agent-loop.ts`、`packages/agent/src/tool-execution.ts`
  - 验收点：`AgentEventSink` 定义在 `types.ts`，两处模块从 `./types.ts` 导入；`@kern/agent` 包根导出与拆分前一致。
- [x] **任务 4：同步文档与决策记录**
  - 涉及文件：`README.md`、`docs/architecture.md`、`docs/changes/README.md`、`.agents/memory/decisions.md`
  - 验收点：文件清单 / 职责描述 / 变更归档 / D18 与实际实现一致。
- [x] **任务 5：收尾（全量 check + 行为不变核对）**
  - 涉及文件：`packages/agent/src/*`
  - 验收点：`bun run format`、`bun run format:check`、`bun run check` 全绿；测试文件未改动且全部通过；diff 无夹带行为变更。

> Review / 验证记录：`tool-execution.ts` 由原 `agent-loop.ts` 第 302 行起代码原样迁入（脚本逐行对比仅两处 `export` 关键字差异，另加文件头注释与 import）；`agent-loop.ts` 由 698 行降至 290 行，`tool-execution.ts` 420 行；测试文件 `agent-loop.test.ts` / `agent.test.ts` 未改动。`bun run format` / `bun run format:check` / `bun run check` 全绿，测试 **293 pass / 0 fail**（33 files）。

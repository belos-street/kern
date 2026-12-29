# Proposal: 拆分 `@kern/agent` 工具执行子系统

> change-id：`20261229-agent-tool-execution-split` · 日期：`2026-12-29` · 状态：已确认（用户授权开始拆分并要求完成后测试）

## 背景与问题

- `packages/agent/src/agent-loop.ts` 共 698 行，同时承担两件事：Agent Loop 编排 / 流式响应转换（约 300 行），以及工具调用执行子系统（约 397 行：串并行调度、参数校验、`beforeToolCall` / `afterToolCall`、截断回退、update emitter、结果消息构造）。
- 两类职责边界清晰但混在一个文件里，后续调整工具执行细节需要在近 700 行文件中定位，主循环结构也不够直观。

## 目标与非目标

- 目标：
  - 从 `agent-loop.ts` 抽出内部模块 `packages/agent/src/tool-execution.ts`，只承载工具调用执行相关逻辑。
  - `agent-loop.ts` 保留 `agentLoop` / `agentLoopContinue`、`runAgentLoop` / `runAgentLoopContinue`、`runLoop`、`streamAssistantResponse` 等循环编排职责。
  - 保持 `src/` 扁平结构，不新增子目录；包入口公开导出、`AgentEvent`、`AgentLoopConfig`、事件时序与运行时行为完全不变。
- 非目标（明确不做，防止范围蔓延）：
  - 不拆 `types.ts`（唯一公开契约、与 PI 文件对照表一致）。
  - 不拆 `agent.ts`（`Agent` 类与 `PendingMessageQueue` / 状态工厂强耦合，当前收益低）。
  - 不新增子目录、不改 `@kern/ai` / `@kern/cli`、不改测试断言、不引入运行期依赖或插件注册表。

## 方案选型

- **方案 A（保持单文件）**：与 PI `agent-loop.ts` 单文件形态一致、改动为零；但工具执行已形成独立子系统，`agent-loop.ts` 继续膨胀会降低主循环可读性。
- **方案 B（扁平拆出 `tool-execution.ts`，推荐）**：以职责边界拆分，新增一个同目录内部模块，不改变公开 API / 目录层级，主循环回到约 300 行；改动集中、可用现有测试作为行为基线。
- **方案 C（加 `loop/` / `tools/` 等子目录或继续拆 `agent.ts`）**：对当前 5 个左右源文件的内核属于过度分层，增加嵌套与跨文件私有管道，且 `tools/` 易与 `@kern/cli` 的内置工具实现混淆。

## 影响面清单（精确到 monorepo 包）

- `packages/ai`：不涉及。
- `packages/agent`：新增 `src/tool-execution.ts`；修改 `src/agent-loop.ts`、`src/types.ts`（仅 `AgentEventSink` 类型定义迁入公共类型文件，包根导出不变）；测试文件不改。
- `packages/cli`：不涉及。
- 新增 workspace 包 / 插件：不涉及。
- 文档与索引：`README.md`、`docs/architecture.md`、`docs/changes/README.md`、`.agents/memory/decisions.md`。

## 验收标准

- `bun run check` 全绿（typecheck + lint + format:check + 既有全部测试通过，测试文件无需改动）。
- `@kern/agent` 包入口导出符号与拆分前一致，`AgentEvent` / `AgentLoopConfig` / 事件顺序无变化。
- `packages/agent/src/` 仍为扁平目录，新增文件仅为 `tool-execution.ts`；文档同步说明内部拆分来源。

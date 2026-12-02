# core 源码导读 — v0.1 快照

> **适用版本**：v0.1 收尾（core 10 文件 / 1736 LOC，2026-12-02 冻结）。
> **版本索引**：[../README.md](../README.md)。本快照不再修改；勘误只在最新快照修订。
> **定位**：`docs/design/` 回答「为什么这样设计」；本目录回答「这一版代码在哪、谁调用谁、改哪里」。
> **原则**：本文档只描述**v0.1 代码真实行为**。与 design 有差异时，先看 [v0.1 实现回写](../../upgrade/v0.1.md#实现回写v01-落地) 的差异表。

## 1. 一句话架构

```text
runtime（装配 + 加锁 + 断连收口）
   └── loop（状态机：模型 → 工具 → 回填，循环到终止）
          ├── hooks（横切：改写 / 闸门 / 洋葱 / 观察）
          └── tools（执行：校验 → 审批 → 执行 → 归一）
                 └── events（每个动作变成一条带 seq 的事件，出站给消费者）
```

内核只做一件事：**把「模型调用 → 工具执行 → 结果回填」重复到终止条件**，并在每个可能崩溃的位置落盘。

## 2. 文件地图

| 文件 | 行数 | 一句话职责 | 关键导出 |
| --- | --- | --- | --- |
| [protocol.ts](../../../src/core/protocol.ts) | 157 | 消息 / 工具 / 模型流的最小协议 | `Message` `ToolCall` `ToolResult` `ModelChunk` `ModelProvider` `ModelResponse` |
| [state.ts](../../../src/core/state.ts) | 177 | 可恢复状态与配对不变量 | `RunState` `PendingCall` `Checkpointer` `assertMessagePairing` `createRunState` |
| [context.ts](../../../src/core/context.ts) | 91 | 运行期上下文与注册工具形态 | `RunContext` `ObserverContext` `ToolContext` `RegisteredTool` |
| [errors.ts](../../../src/core/errors.ts) | 98 | 可 `instanceof` 的错误模型 | `KernelError` `ProviderError` `ToolSuspended` |
| [events.ts](../../../src/core/events.ts) | 106 | 出站事件 union + 信封 | `AgentEvent` `AgentEventBody` `envelope` |
| [hooks.ts](../../../src/core/hooks.ts) | 239 | 钩子协议 + 管线实现 | `AgentHooks` `KernelPlugin` `composeStream` `pipeEvent` `ObserverQueue` |
| [loop.ts](../../../src/core/loop.ts) | 274 | Agent 状态机与收口 | `runLoop` `LoopDeps` |
| [tools.ts](../../../src/core/tools.ts) | 294 | 工具执行管线与调度 | `executeTools` |
| [runtime.ts](../../../src/core/runtime.ts) | 291 | 装配、锁、resume、断连 facade | `createRuntime` `Runtime` |
| [index.ts](../../../src/index.ts) | 9 | 公开 API barrel | 全部 re-export |

## 3. 依赖方向（严格单向）

```mermaid
graph TD
    P[protocol.ts<br/>纯类型] --> S[state.ts]
    P --> C[context.ts]
    P --> E[errors.ts]
    S --> EV[events.ts]
    E --> EV
    P --> H[hooks.ts]
    S --> H
    C --> H
    EV --> H
    H --> L[loop.ts]
    EV --> L
    H --> T[tools.ts]
    L -. "type-only: LoopDeps" .-> T
    T --> L2[loop.ts]
    L --> R[runtime.ts]
    H --> R
    R --> I[index.ts]
```

两个必须知道的点：

1. **`loop.ts` ⇄ `tools.ts` 是类型环，不是运行时环**。`loop` 运行时 import `executeTools`；`tools` 只用 `import type { LoopDeps }`，编译后被擦除。所以 ESM 不会出现循环初始化问题；改代码时也不要把它变成值导入。
2. **core 不 import `plugins/` / `tools/`（defineTool）/ `examples/`**。由 [scripts/check-core.ts](../../../scripts/check-core.ts) 强制，且同时拦截 `@/` 别名写法。依赖注入全部走 `ctx.services` 与插件注册。

## 4. 推荐阅读顺序

| 遍数 | 读什么 | 目标 |
| --- | --- | --- |
| 第 1 遍（契约） | [01-契约层](01-契约层.md) | 认识 `RunState` / `Message` / `AgentEvent` / `RunContext`，知道什么是持久化契约 |
| 第 2 遍（主链） | [03-循环与工具执行](03-循环与工具执行.md) | 跟一次 `runLoop`：五个 saving point、工具管线、终止条件 |
| 第 3 遍（横切） | [02-钩子管线](02-钩子管线.md) | 知道插件从哪些缝插进来、注册序与容错规则 |
| 第 4 遍（入口） | [04-运行时与断连收口](04-运行时与断连收口.md) | 装配顺序、thread 锁、`resume`、消费者 break 后发生了什么 |
| 总装 | [05-端到端调用链](05-端到端调用链.md) | 四条完整调用链 + 「想改 X 动哪里」对照表 |

## 5. 三条铁律（读代码时反复对照）

1. **先事件后异常**：所有错误路径先 `yield { type: 'error' }` 再 throw；abort 例外——先 `tool-call-cancelled(aborted)` + `run-aborted`，再抛 `AbortError`，不发 `error`。
2. **机制进 core，policy 进插件**：core 只保留「循环 + 事件 + 钩子 + 状态契约」；审批规则、重试策略、沙箱、压缩、路由都在插件侧（见 [08 §6](../../design/08-路线图与里程碑.md)）。
3. **一切出站走两级**：`loop/tools` 只产出原始事件 → `runtime.facade.emit` 调 `pipeEvent`（transformEvent）→ `ObserverQueue`（onEvent）→ 消费者。**`onEvent` 与消费者看到同一份最终形态**。

## 6. 术语速查

| 术语 | 代码位置 | 含义 |
| --- | --- | --- |
| thread | `RunState.threadId` | 会话隔离键，checkpointer 主键，锁的粒度 |
| run | `RunState.runId` | 一次 `stream()`；`resume()` 保持同一 runId |
| turn | `runStep` | run 内的一轮「模型 → 工具 → 回填」 |
| totalSteps | `RunState.totalSteps` | thread 级累计轮数；自然终止轮也计 1（F-04） |
| phase | `RunState.phase` | resume 重入点：`model` / `tools` / `turn-end` |
| saving point | `loop.ts` 注释 ①~⑤ | 崩溃后能恢复到哪里的六个落盘点（③b 在 runtime） |
| pending | `RunState.pendingToolCalls` | 工具派发的持久化单元（pending / running / completed） |

## 7. 文档索引

| 文档 | 内容 |
| --- | --- |
| [01-契约层](01-契约层.md) | protocol / state / context / errors / events 逐导出说明与不变量 |
| [02-钩子管线](02-钩子管线.md) | 15 个钩子的分类、组合方式、容错矩阵、onEvent 队列 |
| [03-循环与工具执行](03-循环与工具执行.md) | `runLoop` 状态机、五保存点、`executeTools` 管线与调度 |
| [04-运行时与断连收口](04-运行时与断连收口.md) | `createRuntime`、thread 锁、facade、resume、断连合成 |
| [05-端到端调用链](05-端到端调用链.md) | 四条调用链 + 扩展点对照表 + 调试技巧 |

> 行号会随实现漂移；文档中的定位以**函数名 / 导出名**为准。

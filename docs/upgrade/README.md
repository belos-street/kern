# Kern 版本升级计划

> 本目录是**执行计划**，不替代设计决策。设计权威仍以 [08-路线图与里程碑](../design/08-路线图与里程碑.md)、[09-harness层设计](../design/09-harness层设计.md) 与 [10-扩展能力与编排层](../design/10-扩展能力与编排层.md) 为准。
>
> 原则：一次只推进一个版本；协议先行；每个版本有独立退出标准；不跨版本夹带；每版结束做文档回写。

## 版本总览

| 版本 | 主题 | 验收 | 状态 | 计划 |
| --- | --- | --- | --- | --- |
| v0.1 | 最小闭环 | T0：CLI 天气 Agent | 进行中 | [v0.1](v0.1.md) |
| v0.2a | harness 前半 | T1 / T2 / T2a | 未开始 | [v0.2a](v0.2a.md) |
| v0.2b | harness 后半 | T2b / T3 / T4 | 未开始 | [v0.2b](v0.2b.md) |
| v0.3 | harness-safe | T5 / T7（含 T7b） | 未开始 | [v0.3](v0.3.md) |
| v0.4a | harness-scale 前半 | T6：OTel / todo / compaction | 未开始 | [v0.4a](v0.4a.md) |
| v0.4b | harness-scale 后半 | T8：子 agent / 路由 / 评测 | 未开始 | [v0.4b](v0.4b.md) |
| v1.0 | ecosystem | 知识库问答：MCP / RAG / skills | 未开始 | [v1.0](v1.0.md) |
| v1.x | 编排层（可选） | W1–W6 | 可选 / 非承诺 | [v1.x](v1.x.md) |

## 依赖关系

```text
v0.1 协议与 T0
  ├─ v0.2a  sandbox + 文件工具 + T1/T2/T2a
  │    └─ v0.2b  SQLite + 权限审批 + T2b/T3/T4
  │         └─ v0.3  完整审批 + 恢复 + T5/T7
  │              ├─ v0.4a  OTel + todo + compaction + T6
  │              └─ v0.4b  子 agent + 路由 + 评测 + T8
  └─ v1.0  MCP / RAG / skills / 知识库问答
v1.x  Kern Graph：独立编排层，不反向依赖 core
```

## 当前状态

- **v0.1 进行中**：包初始化、协议类型、`RunState` / `PendingCall` / `PendingApproval`、`MemoryCheckpointer`、消息配对不变量与基础测试已完成。
- **v0.1 未完成**：hooks 管线、Agent Loop、openai-compatible Provider、工具执行管线、thread 锁、CLI、天气 Agent、T0 全绿。
- **v0.2a 及之后**：未开始。不要提前实现 v0.2 / v0.3 的审批、压缩、子 agent 或 OTel。

## 执行规则

1. **协议先行**：v0.1 先冻结 `ModelProvider` / `AgentHooks` / `AgentEvent` / `RunState` / `Checkpointer` / `ToolCallContext`；后续版本只填实现，不静默改签名。
2. **单版本退出**：每个版本有明确的 T 任务与命令验收；未达到退出标准不进入下一版。
3. **不夹带**：一个版本只做本版范围；发现设计缺口先回写对应 design 文档，再加进下一版计划。
4. **文档回写**：每版结束更新本目录状态、`08` 里程碑与受影响设计文档；历史 review 保留原文，不追改。
5. **验证优先**：每版至少有一个可回放的 T 任务或 manifest；不用「能聊天」当验收。

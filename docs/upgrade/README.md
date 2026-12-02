# Kern 版本升级计划

> 本目录是**执行计划**，不替代设计决策。设计权威仍以 [08-路线图与里程碑](../design/08-路线图与里程碑.md)、[09-harness层设计](../design/09-harness层设计.md) 与 [10-扩展能力与编排层](../design/10-扩展能力与编排层.md) 为准。
>
> 原则：一次只推进一个版本；协议先行；每个版本有独立退出标准；不跨版本夹带；每版结束做文档回写。

## 版本总览

| 版本 | 主题 | 验收 | 状态 | 计划 |
| --- | --- | --- | --- | --- |
| v0.1 | 最小闭环 | T0：CLI 天气 Agent | 已完成 | [v0.1](v0.1.md) |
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
  │         └─ v0.3  多 pending 审批 + 恢复 + T5/T7
  │              └─ v0.4a  OTel + todo + compaction + T6
  │                   └─ v0.4b  子 agent + 路由 + 评测 + T8
  └─ v1.0  MCP / RAG / skills / 知识库问答
v1.x  Kern Graph：独立编排层，不反向依赖 core
```

## 当前状态

- **v0.1 已完成**：协议冻结（含完整 `AgentHooks`）、钩子管线、Agent Loop（五保存点 + phase 重入 + F-01 seq 预留）、工具执行管线（F-03 单向配对 / F-07 超时外层 / F-13 并发上限）、openai-compatible Provider（SSE 聚合 / finishReason / 错误三分类）、内存 Checkpointer 插件、进程内 thread 锁（F-02 facade / M-01 断连合成）、CLI 天气 Agent、T0 录制回放全绿。core 10 文件 / 1736 LOC（≤1800 门禁）。
- **v0.1 退出验收**：`bun run check` 全绿（typecheck / 43 src + 5 examples / lint / format / import 边界 + LOC）；T0 五条回放用例通过；spikes 68 / demo 5/5 保持绿；review 报告的 P1 契约缺口已清零（见 [v0.1 复核修订](v0.1.md#复核修订v01-review已全部清零)）。
- **v0.2a 及之后**：未开始。单审批 deny/expiry 已在 v0.1 收口；多 pending 审批、`running` 崩溃恢复（v0.1 对 `running` 直接拒绝 resume）、SQLite、OTel、压缩、子 agent 仍属后续版本；`hookTimeoutMs` / `wrapToolExecution` 仅冻结签名。

## 执行规则

1. **协议先行**：v0.1 先冻结 `ModelProvider` / `AgentHooks` / `AgentEvent` / `RunState` / `Checkpointer` / `ToolCallContext`；后续版本只填实现，不静默改签名。
2. **单版本退出**：每个版本有明确的 T 任务与命令验收；未达到退出标准不进入下一版。
3. **不夹带**：一个版本只做本版范围；发现设计缺口先回写对应 design 文档，再加进下一版计划。
4. **文档回写**：每版结束更新本目录状态、`08` 里程碑与受影响设计文档；历史 review 保留原文，不追改。
5. **验证优先**：每版至少有一个可回放的 T 任务或 manifest；不用「能聊天」当验收。
6. **core LOC 预算演进**：1800 是跨版本硬门禁。v0.1 收尾 1736 行，余量约 64 行。后续版本向 core 加功能必须遵守「**机制进 core，policy 进插件**」——core 只加最小机制（`wrapToolExecution` 洋葱、`running` 崩溃恢复等），审批规则 / 重试策略 / 压缩 / 路由 / 子 agent 编排 / 沙箱 / 文件工具 / Checkpointer 实现全进插件 / harness。每版启动前先核算 core 增量预算；若无法在余量内以机制形式落地，先回写 [08 §6](../design/08-路线图与里程碑.md) 重议门禁口径，再动代码。详见 [v0.1 实现回写](v0.1.md#实现回写v01-落地) 与 v0.2a/b/0.3 各自的 core LOC 约束段。

# Kern — 可插件化 Agent 运行时内核

> **Kern**（Kern Agent Runtime）— a minimal, plugin-first agent runtime for TypeScript.
>
> 仿 Vite 插件形态的 Agent 基座：内核只保留最小闭环，模型、工具、记忆、沙箱、观测全部插件化

> **状态**：v0.1 已实现（T0 全绿，core 10 文件 / 1736 LOC）；v0.2+ 文档先行
> **仓库**：<https://github.com/belos-street/kern>
> **配套文档**：[设计文档](docs/design/08-路线图与里程碑.md) · [版本升级计划](docs/upgrade/README.md)
> **项目名**：`Kern`；仓库名 `kern`（被占用时用 `kernjs`）；npm scope `@kernjs/*`
> **边界**：本项目是 **single-agent runtime 的 core**，不是 workflow runtime；图 / DAG、多阶段闸门、多 Agent 编排属于 core 之上的独立编排层（见 [10-扩展能力与编排层](docs/design/10-扩展能力与编排层.md)）。

## 项目定位

**学习型项目**，不是 LangChain 的替代品。

- 用 LangChain 学「是什么」，用自研内核懂「为什么」
- 建议启动时机：理解 LangChain.js / LangGraph 基本概念后启动 v0.1；本项目不依赖外部仓库
- 终极验收：harness 纵向切片任务集 T1–T8（见 [09-harness层设计](docs/design/09-harness层设计.md)）；v0.3+ 可选对照：用同一需求做一次独立实现，比较两套实现的差距，不依赖外部仓库

### 边界：single-agent runtime core，不是 workflow runtime

本项目的主体是**单 Agent 执行内核**：一次 run 只做「模型调用 → 工具执行 → 结果回填」的循环，外加事件与钩子。

它**不负责**工作流编排——图 / DAG、多阶段闸门、多 Agent 协作、工作流状态机都属于 core 之上的编排层；core 不感知、也不 import 它们。分层如下：

| 层 | 职责 | 归属 |
| --- | --- | --- |
| core | 单 Agent run：Loop / Event / Hooks + `RunState` 契约 | 本项目 |
| plugins | Provider / 工具 / Checkpointer / 沙箱 / OTel | 本项目 |
| harness | coding agent 插件集 + preset | 本项目 |
| 编排层（未来） | 图 / DAG、节点闸门、多 Agent | 独立包，见 [10](docs/design/10-扩展能力与编排层.md) |
| 应用层 | 业务 Agent / 具体工作流 | 使用方 |

> 判断标准：任何模块若能移出 core 而 core API 仍自洽，就必须移出。图编排层正是这条标准的直接推论。

## 为什么值得做

| 价值 | 说明 |
| --- | --- |
| **补断层** | 从「会用 LangChain」到「理解框架为什么这样设计」；用自研内核反推设计动机与取舍 |
| **硬约束** | 内核 ≤10 文件 / 总 LOC ≤1800、运行时仅依赖 Zod、插件可独立删除；约束逼出真实设计判断，而不是功能堆叠 |
| **可验收** | T1–T8 纵向任务集，验收标准是读 / 改 / 跑测试 / 审批 / 恢复 / 压缩 / 子 agent，不是「能聊天」 |
| **可对照** | 与 LangChain / LangGraph / DeepAgents 逐项对照；差异点就是知识盲区清单 |
| **可迁移** | core + harness 可落到真实场景（coding agent、PRD 工作流）；工作流需求由编排层承接，不污染 core |
| **可作品化** | 设计文档 + 可运行 harness + 回归用例 + trace，构成完整工程作品，而不只是「我学过某个框架」 |

## 目标 / 非目标

| 目标 ✅ | 非目标 ❌ |
| --- | --- |
| 内核文件 ≤ 10、core 总 LOC ≤ 1800、单文件目标 ≤ 300 行（口径见 [08](docs/design/08-路线图与里程碑.md)） | 对标 LangChain 功能全覆盖 |
| 一切能力皆插件，可独立替换 | 通用低代码 Agent 平台 |
| 流式优先：run / model 事件流（`stream` / `resume` / `Provider.stream`）用 `AsyncGenerator`；工具执行保持 `Promise` | 生产级性能与稳定性承诺 |
| 类型安全：Zod + TS strict 端到端 | 多语言 SDK |
| 通过钩子设计倒逼理解框架设计动机 | 开源竞争 |

> 非目标补充：core 不做工作流编排（图 / DAG、多阶段闸门、多 Agent 调度）；这部分由 core 之上的独立编排层承担，见 [10-扩展能力与编排层](docs/design/10-扩展能力与编排层.md)。

## 核心理念

1. **内核最小化**：内核负责「循环 + 事件 + 钩子」，并冻结 `RunState` / Checkpointer 契约；判断标准：任何实现模块若能移出内核而内核 API 仍自洽，就必须移出。
2. **一切皆插件**：模型 Provider、工具、记忆、沙箱、观测全部通过统一插件协议注册，内核零运行时依赖（仅 Zod）。
3. **流式优先**：事件与模型调用签名第一天就是 `AsyncGenerator`；工具执行保持 `Promise<ToolResult>`，事后补流式等于重写。
4. **钩子三参照**：Vite hooks（命名与时机）+ Koa 洋葱（组合模型）+ LangChain middleware（Agent 场景钩子集合）。
5. **协议先行**：v0.1 即定义全部钩子与 `resume()` 签名（no-op / 透传占位），v0.2 只填实现不改协议。

## 架构总览

```mermaid
graph TB
    subgraph APP[应用层]
        A[业务 Agent 插件<br/>客服 / 数据分析 / 编排]
    end
    subgraph CORE[Kern Core（@kernjs/core）]
        B[Agent Loop<br/>模型调用 → 工具 → 结果回填 → 循环]
        C[事件分发<br/>transformEvent + onEvent]
        D[Hook 管线<br/>transformInput / wrapModelCall / wrapToolCall / ...]
    end
    subgraph PLUGINS[能力插件层]
        E[模型 Provider 插件]
        F[工具插件]
        G[记忆与状态插件]
        H[沙箱插件]
        I[可观测性插件]
    end
    subgraph INFRA[基础设施]
        J[Claude / GPT / GLM / DeepSeek]
        K[Redis / PostgreSQL]
        L[Bun 子进程 / 容器]
    end
    A -->|invoke / stream| B
    B --> C
    C --> D
    E -->|注册钩子| D
    F -->|注册钩子| D
    G -->|注册钩子| D
    H -->|注册钩子| D
    I -->|注册钩子| D
    E --> J
    G --> K
    H --> L
```

> 图中 APP 层的「编排」属于应用层 / 未来编排层，不属于 core；core 只做单 Agent run。边界与扩展清单见 [10](docs/design/10-扩展能力与编排层.md)。

## 文档索引

| 文档 | 内容 | 状态 |
| --- | --- | --- |
| [01-总体架构设计](docs/design/01-总体架构设计.md) | 设计原则、分层架构、依赖方向、包结构 | v2 草案 |
| [02-核心循环与事件系统](docs/design/02-核心循环与事件系统.md) | Agent Loop 状态机、终止条件、事件协议 | v2 草案 |
| [03-插件系统与钩子设计](docs/design/03-插件系统与钩子设计.md) | 插件协议、钩子清单、洋葱组合、生命周期 | v2（核心） |
| [04-模型Provider抽象](docs/design/04-模型Provider抽象.md) | 统一模型接口、流式 chunk 协议、多 Provider 适配 | v2 草案 |
| [05-工具系统](docs/design/05-工具系统.md) | 工具定义、执行管线、错误策略、并发 | v2 草案 |
| [06-状态与记忆管理](docs/design/06-状态与记忆管理.md) | RunState、Checkpointer、上下文窗口策略 | v2 草案 |
| [07-沙箱与可观测性](docs/design/07-沙箱与可观测性.md) | 沙箱分级、OTel 埋点、成本观测 | v2 草案 |
| [08-路线图与里程碑](docs/design/08-路线图与里程碑.md) | v0.1 → v1.0 里程碑、验收标准、任务分解 | v2 草案 |
| [09-harness层设计](docs/design/09-harness层设计.md) | coding agent 插件集 + preset、契约表、T1-T8 任务集 | 提纲 |
| [10-扩展能力与编排层](docs/design/10-扩展能力与编排层.md) | core 边界、LangGraph-like 编排层蓝图、后续能力地图 | 提纲 |
| [版本升级计划](docs/upgrade/README.md) | 按版本拆分的执行 todo、依赖与退出标准 | 执行计划 |
| [core 源码导读](docs/core/README.md) | 按版本快照：文件关系、逐函数职责、四条调用链、改动落点 | [v0.1](docs/core/v0.1/README.md) 已冻结 |

## 技术栈

| 类别 | 选型 | 说明 |
| --- | --- | --- |
| 运行时 | Bun | `Bun.spawn` 沙箱、原生 TS、单二进制部署；v0.1–v1.0 不引入 Rust/Go |
| 语言 | TypeScript（strict） | 全量严格模式 |
| Schema | Zod + JSON Schema | Agent / 插件配置与工具作者侧用 Zod；工具协议层以 JSON Schema 为唯一真源 |
| HTTP/SSE 壳（可选） | Bun.serve 起步；Hono 可选 | v0.2 先用 Bun 原生单端点；多路由 / 鉴权 / 中间件 / OpenAPI 变复杂后再引入 Hono（独立包，不进 core） |
| Lint / Format | oxlint / oxfmt | 单引号、无分号、2 空格 |
| 可观测性 | OpenTelemetry | span 导出 Langfuse / LangSmith |

> **性能结论**：Agent runtime 的瓶颈是模型延迟、网络与工具 I/O，不是 JS 计算，Bun + TS 足够；v0.1–v1.0 不引入 Rust/Go。Rust/Go 只在高并发 SSE 网关、CPU 密集解析 / 向量检索、容器编排、海量 trace 等未来场景作为可选插件 / 旁路服务，不进 core。core 保持 runtime-agnostic，`Bun.spawn` 只出现在 sandbox 插件；未来嵌到 Node 20 项目时换 Node sandbox 实现即可。

> **HTTP 壳结论**：单端点 SSE + resume 用 `Bun.serve` 足够；Hono 的价值在路由、中间件、鉴权、OpenAPI，不在性能。它是 server 包的可选依赖，不影响 core 零依赖。

## 目录规划

```
kern/
├── README.md              # 本文件
├── docs/
│   ├── design/            # 设计文档 01–10（为什么这样设计）
│   ├── core/              # 源码导读：文件关系 / 函数职责 / 调用链
│   ├── review/            # 复核报告（历史记录，不追改）
│   └── upgrade/           # 版本执行计划与 todo
├── spikes/                # 设计验证子包（自包含 Bun；不是 core）
├── demo/                  # review 验证脚本（SSE 聚合 / 沙箱 / 压缩 / 协议探针 / 锁）
├── src/
│   ├── core/              # 内核 10 文件（≤1800 LOC 门禁）
│   ├── plugins/           # v0.1 内置插件；v0.2 抽为 packages/plugin-*（规划）
│   └── tools/             # @kernjs/tools 作者糖（defineTool）
├── scripts/               # CI 门禁（import 边界 + LOC）
├── packages/              # v0.2 起：@kernjs/core、plugin-*、harness、graph（规划）
└── examples/              # 示例 Agent（weather 已落地 → coding agent CLI 规划）
```

> `spikes/` 已从 `agent-kernel/spikes` 迁入本仓库，是自包含 Bun 子包，只验证设计假设，不是 core，也不 import `src/`。
> 设计文档已迁入 `docs/design/`，版本执行计划在 `docs/upgrade/`；旧的 `doc/` 目录不再使用。

## 设计验证 spike

`spikes/` 是 v0.1 之前的设计验证子包，覆盖流式中间件、checkpoint 配对、审批恢复、并发调度等高风险假设，**不是产品 core**。

- 位置：`spikes/`，自有 `package.json` / `tsconfig.json` / `bun.lock`。
- 覆盖：68 条测试（洋葱组合、零 chunk 重试、checkpoint ③/④、principal、审批 allow / deny / expiry、并发工具、事件配对等）。
- 当前结果：`bun test` 68 pass；`bun run typecheck` 通过；`bun run src/run-task.ts` 5/5 manifests valid。

```bash
cd spikes
bun test
bun run typecheck
bun run src/run-task.ts   # 校验 T1/T2/T2a/T2b/T5 manifest
```

> 约定：`spikes/` 不进入 `src/`，也不被 root 的 lint / format / test 扫描；它只回答「设计假设是否成立」。v0.1 core 稳定后，按 `docs/design/09` 的约定删除或把验证过的原型迁入 `src/`。

## 验证 demo

`demo/` 是第三轮外部评审（review v2）配套的可行性验证脚本，补齐 spike 未覆盖的高风险机制，**不是 core**：

- 覆盖：SSE 分片聚合（04）、Windows L1 沙箱含进程树 kill / pre-aborted（07）、压缩成对删除（06/03）、协议疑点探针（seq / 计数 / 配对 / abort 延迟）、per-thread 锁（06 §2.3）。
- demo 04 是**历史 spike 诊断**：探针只反映 `spikes/` 原型；其中 F-01 / F-03② / F-04 已在 v0.1 core 落地并有回归，verdict 为 `NOT-CONFIRMED` 表示该缺口在当前 spike 已修复。
- demo 04 经相对路径 `../spikes` 驱动 spike 真实代码做诊断；其余自包含、零第三方依赖。
- 当前结果：`bun run run-all.ts` **5/5 ok**。

```bash
cd demo
bun run run-all.ts
```

> 评审产物（`review-*.md`）保留在 kb-vault 知识库作为历史记录；本仓库通过 `docs/upgrade/` 任务书引用 finding ID（F-xx / M-xx）对应评审结论。

## 里程碑概览

| 版本 | 主题 | 验收标准 |
| --- | --- | --- |
| v0.1 | 最小闭环（全签名占位） | T0：CLI 天气 Agent（流式 + 工具调用 + 多轮会话 + thread 锁；`wrapModelCall` 异步生成器洋葱） |
| v0.2a | harness 前半 | T1 / T2 / T2a：读 + 编辑（`wrapToolCall` allow 分支；bash 走 `execCommand`） |
| v0.2b | harness 后半 | T2b / T3 / T4：审批 deny 分支 + 多文件重构 + 测试修复循环 |
| v0.3 | harness-safe | T5 / T7（含 T7b）：完整审批协议 + 崩溃恢复；可选对照：重写智能客服 |
| v0.4a | harness-scale 前半 | T6：上下文压缩 + otel / todo |
| v0.4b | harness-scale 后半 | T8：子 agent 委派 + 模型路由 + 评测 |
| v1.0 | ecosystem | MCP 工具接入 + RAG 检索插件 + 技能系统 |

详见 [08-路线图与里程碑](docs/design/08-路线图与里程碑.md) 与 [09-harness层设计](docs/design/09-harness层设计.md)。

> 📌 v0.2 主验收已从「重写智能客服」切换为 coding agent 纵向切片（客服测不出审批、压缩、沙箱等新钩子）；客服类任务降为 v0.3+ 可选对照，学习路线连接不断。

> 编排层（图 / DAG、多 Agent 工作流）不在上表承诺范围内；作为后续扩展候选，见 [10-扩展能力与编排层](docs/design/10-扩展能力与编排层.md)。

## 与 LangChain / LangGraph 学习路线的关系

```mermaid
graph LR
    S1[第一阶段<br/>基础认知] --> S2[第二阶段<br/>LangChain 深入]
    S2 --> K[v0.1 内核启动<br/>用 LangChain 概念反推设计]
    K --> S3[第三阶段<br/>LangGraph 编排]
    S3 --> K2[v0.2a / 2b harness<br/>T1-T4 纵向切片]
    S3 --> P3[编排项目对照]
    K2 -.对照.-> P3
    K2 -.对照 DeepAgents.-> DA[DeepAgents<br/>本质即 harness]
    S4[第四阶段<br/>向量检索] --> K3[v1.0 RAG 检索插件]
```

> 图中只描述概念关系；Kern 自身文档在 `docs/design` 与 `docs/upgrade`，不链接外部仓库。

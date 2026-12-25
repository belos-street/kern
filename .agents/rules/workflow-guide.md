---
name: workflow-guide
description: 意图→工作流决策表，根据用户请求类型路由到对应 workflow，保证不同场景走不同步骤
alwaysApply: true
---

# 工作流决策表（Workflow Guide）

根据用户请求的**意图类型**路由到对应工作流。命中后先读对应 `.agents/workflows/<workflow>.md` 再动手。

## 一、意图 → 工作流

| 用户意图 / 场景 | 工作流 | 关键闸门 |
| --- | --- | --- |
| 新功能 / 新工具 / 新 Provider / 新 workspace 包 / 新扩展 | [feature-development](../workflows/feature-development.md) | 复杂需求先出三层文档等确认（spec-first） |
| 报障 / 缺陷 / 行为不符 / 测试失败 | [bug-fix](../workflows/bug-fix.md) | 先复现再修复；最小改动；回归用例 |
| 线上阻断 / 密钥泄漏 / 数据损坏紧急处理 | [hotfix](../workflows/hotfix.md) | 最小止血；事后 24h 内补记录与测试 |
| 结构调整 / 包拆分 / 目录迁移 / 技术债清理 | [refactor](../workflows/refactor.md) | 必走三层文档；行为不变；分步迁移 |

## 二、判定规则

1. **无法确定意图** → 先用 `grill-me` 技能或提问把需求问清楚再路由；
2. **混合意图**（如「重构顺便加个功能」）→ 按最重的工作流执行，并在文档里显式拆开「重构项」与「功能项」；
3. **简单改动**（1~2 文件、不跨包契约、需求明确）→ 豁免 spec-first 闸门，但其余步骤（读决策与层边界、质量验证、`verification` 自检）不豁免；
4. **与既有规则冲突** → 以 `spec-first.md` 和 `layer-boundaries.md` 的禁令为准。

## 三、所有工作流的公共红线

- 复杂需求未确认前禁止改 `packages/` 下源码（`spec-first`）；
- 动手前先读：`.agents/memory/decisions.md`、`.agents/rules/layer-boundaries.md` 与相关架构文档（`docs/architecture.md`）；
- 完成前必跑：`bun run typecheck` 和 `bun run lint`，测试相关跑 `bun test packages`（或 `bun run check`），执行 `verification.md` 自检并留痕；
- 协议 / 行为变更同步更新 `docs/architecture.md`；升级路线变更同步 `docs/upgrade/`；
- 提交信息遵循 Conventional Commits（中文描述），复杂提交带 change-id；**严禁提交 `.env` 或任何 API 密钥**。

---
name: spec-first
description: 规范先行闸门规则，约束 LLM 对复杂需求「先出方案 → 等确认 → 再动码」，防止先动手再确认
alwaysApply: true
---

# 规范先行闸门规则

复杂需求必须「先出方案 → 等确认 → 再动码」。**未经用户确认，禁止创建/修改 `packages/` 下的业务源码。** 本规则是强制闸门，不是建议。

## 一、何时触发（满足任一即触发）

1. 预计改动 **3+ 个代码文件**；
2. **跨包 / 跨层**改动（例如同时涉及 `packages/ai`、`packages/agent`、`packages/cli` 中两个及以上包，或新增 workspace 包）；
3. 涉及**协议、状态机、循环语义或会话格式**变更（如改 `AssistantMessageEvent` / `AgentEvent` 事件类型、turn 终止条件、`SessionEntry` 字段）；
4. 需求**含糊或存在多种实现解读**（如“加一个 TUI”“加插件系统”但没定边界与包归属）。

## 二、闸门流程（触发后必须执行）

1. **判断复杂度** → 命中上述条件才继续；简单改动直接做（见「豁免」）。
2. **生成 change-id** → `YYYYMMDD-<kebab主题>`，如 `20261225-tui-print-mode`。
3. **产出三层文档**（模板见 `docs/templates/change/`）→ 写入 `docs/changes/<change-id>/`：
   - `proposal.md`：背景、目标与非目标、方案权衡、**影响面清单（精确到 workspace 包与引用点）**、验收标准；
   - `design.md`：技术设计（数据结构、事件流、接口签名、包依赖方向）、涉及文件清单（改动 / 新增 / 删除）、与 `.agents/rules/layer-boundaries.md` 的符合性说明、风险与已知坑；
   - `tasks.md`：按依赖排序的任务列表，每项「目标 → 涉及文件 → 验收点」。
4. **产出后立即停止**，向用户呈现方案，等待明确「确认通过」。
5. **确认后执行** → 按 `tasks.md` 逐项实现，最后走 `verification.md` 自检。

## 三、禁令

- 未经确认，禁止创建/修改/删除任何 `packages/` 下业务源码；
- 禁止以「先做个最小实现试试」等理由绕过闸门；
- 禁止在等待确认期间顺手动其它源码文件。

## 四、豁免（不触发闸门）

- 简单改动：预计 **1~2 个文件**、跨包不改公开契约、需求明确无歧义；
- 纯文档 / 注释 / 教学 HTML / SVG / `.agents` 协作资产调整；
- 用户明确表示「不用出方案，直接改」。

## 五、机器校验兜底（可选启用）

- 启用方式（一次性）：`git config core.hooksPath .githooks`；
- 校验脚本：`scripts/check-spec-first.mjs`（`commit-msg` 钩子调用）：当暂存改动中 `packages/` 非测试代码文件 **≥3 个**且提交信息不含 `change-id` 时拒绝提交；
- `--no-verify` 为知情逃生舱，不作为默认路径。

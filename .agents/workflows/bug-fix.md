# Workflow: bug-fix（缺陷修复）

> 适用：报障 / 缺陷 / 行为不符 / 测试失败。由 `workflow-guide.md` 决策表路由。

## 步骤

1. **复现** → 先复现问题；能写回归测试的先写失败测试（TDD）。
2. **定位根因** → 用代码阅读 / 最小脚本 / 本地 SSE mock 定位根因（分层排查：Provider SSE 解析 → agent loop 状态归约 → session 持久化 → CLI 参数与 env）。注意区分模型端点自身行为差异（DeepSeek vs LM Studio）与适配器 bug。
3. **复杂度判断（spec-first 闸门）** → 涉及跨包协议变更或 3+ 文件时先出方案等确认；单点修复直接进行。
4. **最小修复** → 只改根因，不扩大范围，不顺手重构，遵守 `layer-boundaries.md`。
5. **回归验证** → 新测试通过，同时跑 `bun test packages` 确认没有连带回归（例如事件顺序、工具结果顺序、恢复重放）。
6. **质量验证** → `bun run typecheck` 与 `bun run lint` 保持 0 错误；核对 diff 只含根因修复。
7. **复盘沉淀** → 常见踩坑补进 `docs/architecture.md` 对应层小节或 `docs/teaching/` 避坑提示；重要结论追加 `decisions.md`；提交遵循规范（`fix(...): ...`）。

# Workflow: refactor（重构 / 结构调整）

> 适用：结构调整 / 包拆分 / 目录迁移 / 技术债清理。由 `workflow-guide.md` 决策表路由。

## 步骤

1. **范围界定** → 明确重构边界与目标（行为不变 / 降低耦合）；目录迁移优先用 `git mv` 保留历史。
2. **三层文档（spec-first 必走）** → 重构影响面大，必须在 `docs/changes/<change-id>/` 产出三层文档（影响面清单覆盖所有 import 引用点、`tsconfig.json` paths、package.json 依赖与文档链接）并**停下等确认**。
3. **行为不变原则** → 重构不混入新功能；必要时先写行为基线测试再重构。
4. **分步迁移** → 每步独立可验证：迁一小块 → `bun run typecheck && bun test packages` 绿 → 再下一步。
5. **引用与索引同步** → 同步更新 `package.json` workspaces / dependencies、`tsconfig.json` paths、`AGENTS.md` 索引、`docs/architecture.md`、`docs/teaching/` 中的文件路径引用。
6. **质量验证** → `bun run check` 全绿；diff 核对无夹带功能变更。
7. **提交** → 按迁移步骤原子提交（`refactor(scope): ...`），提交信息带 change-id；结论沉淀 `decisions.md`。

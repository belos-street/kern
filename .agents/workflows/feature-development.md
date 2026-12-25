# Workflow: feature-development（新功能开发）

> 适用：新功能 / 新工具 / 新 Provider / 新 workspace 包 / 新扩展。由 `workflow-guide.md` 决策表路由。

## 步骤

1. **需求澄清** → 含糊先用提问或 `grill-me` 技能澄清，明确目标与非目标。
2. **复杂度判断（spec-first 闸门）** → 预计 3+ 代码文件 / 跨包 / 涉协议或循环状态变更 → 在 `docs/changes/<change-id>/` 产出 `proposal.md`、`design.md`、`tasks.md`（模板在 `docs/templates/change/`）并**停下等确认**；简单改动直接进入下一步。
3. **读项目事实** → 读 `.agents/memory/decisions.md`、`.agents/rules/layer-boundaries.md`、`docs/architecture.md` 对应层，确认改动落在正确的包里（能放外层扩展就不进内核）。
4. **实现** → 按 `belos-street` 代码规范在目标包内实现，遵循单向依赖（`cli → agent → ai`）；新 workspace 包需在根 `package.json` 的 `workspaces` 内建目录并声明 `workspace:*` 依赖与 `tsconfig.json` paths。
5. **补测试** → 核心逻辑必须写测试（纯逻辑用 faux / 内存 / 临时目录，不碰真实 API Key）。
6. **质量验证** → `bun run typecheck`、`bun run lint`、`bun test packages` 全绿；必要时做一次真实命令行冒烟（`.env` DeepSeek 或本地 LM Studio，记得 `--no-api-key` 测试本地）。
7. **范围核对** → 对照 `proposal.md` / 影响面清单核对实际改动，剔除无关变更与孤儿 import。
8. **文档同步** → 协议 / 参数 / 行为变更更新 `docs/architecture.md`（必要时 `docs/teaching/` 与 README）；新决策追加 `.agents/memory/decisions.md`。
9. **提交** → `verification.md` 自检并附命令输出摘要；遵循 `git-commit-message.md`，复杂提交带 change-id；未获明确要求不 push。

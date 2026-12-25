# Workflow: hotfix（紧急修复）

> 适用：密钥误提交 / 数据丢失风险 / 会话文件被写坏等阻断性问题。由 `workflow-guide.md` 决策表路由。

## 步骤

1. **确认紧急程度与止损面** → 如密钥泄漏：先提醒用户**立即吊销 / 轮换 Key**（git 历史删除不等于密钥安全）；如会话文件损坏风险：先停止写入路径。
2. **最小止血** → 只做阻断问题所需的单点改动，禁止夹带重构或新功能。
3. **立即验证** → 跑 `bun run typecheck` 与最小复现脚本 / 回归测试确认止血有效；切勿把 `.env` 或 key 贴进 commit 或对话。
4. **提交** → Conventional Commits（`fix:` 前缀，描述中注明 `hotfix`），默认不 push 除非用户明确要求。
5. **事后补记录** → 24h 内在 `docs/changes/<change-id>/` 补齐 `proposal/design/tasks`（含事故背景、根因、止血与根治项），补上长期回归测试。
6. **复盘** → 结论写入 `.agents/memory/decisions.md`；若是流程漏洞（例如缺少密钥检查），补强 `.agents/rules/` 或 pre-commit 脚本。

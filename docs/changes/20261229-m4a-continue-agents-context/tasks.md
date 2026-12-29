# Tasks: M4a 会话实用化（`--continue` 与向上查找 `AGENTS.md`）

> change-id：`20261229-m4a-continue-agents-context` · 日期：`2026-12-29`

## 实现任务

1. [x] Slice A（Agent 实现，强模型测试契约）：`packages/cli/src/system-prompt.ts` 的 `loadContextFiles` 向上查找 `AGENTS.md`，根→cwd 顺序。
2. [x] Slice B（Agent 实现，强模型测试契约）：`parseArgs` 支持 `-c` / `--continue`；`cli.ts` 主流程接入 `SessionManager.list` / `open` 恢复最近会话、损坏跳过与无历史新建提示；`help.ts` 补选项说明。
3. [x] 主会话 review 两个切片 diff，跑 `bun run format` / `bun run format:check` / `bun run check`（289 pass / 0 fail）。
4. [x] 文档同步：`README.md`（CLI 选项表 + 说明）、`docs/architecture.md`（4.3 system prompt / 4.5 CLI）、`docs/upgrade/outline.md` 与 `docs/upgrade/README.md`（M4a 状态）、`docs/changes/README.md`、`.agents/memory/decisions.md`（D17）。

> Review 记录（主会话）：Slice A/B diff 仅修改白名单文件（`system-prompt.ts`、`cli.ts`、`help.ts`），无测试篡改；`loadContextFiles` 顺序/空文件/根停止逻辑与 `--continue` 互斥、路径解析、损坏跳过、无历史提示均符合契约；`bun run check` 289 pass / 0 fail。

## 验收命令

```bash
bun run format
bun run format:check
bun run check
```

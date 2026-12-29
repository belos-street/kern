# Tasks: M5b 上下文压缩（Compaction）与会话分支

> change-id：`20261229-m5b-compaction-branch` · 日期：`2026-12-29`

## 实现任务

1. [x] `packages/cli/src/compaction.ts`：`createCompactionSummaryMessage`、token 估算、`renderTranscriptForSummary`、`computeSummaryInputBudget`、摘要 prompt 常量。
2. [x] `packages/cli/src/session-manager.ts`：
   - `SESSION_VERSION = 2`，`SessionEntry` 联合类型（message / compaction / custom / reserved / unknown opaque）；
   - `parseHeader` 兼容 v1/v2，`parseEntry` 公共骨架校验 + unknown opaque；
   - `applyEntry` / `getBranch` 树完整性校验（重复 id、缺失 parent、环、未知 leaf）；
   - `buildMessages` compaction 重建（summary + 保留区 + 后续消息）与 `firstKeptEntryId` 校验；
   - `appendCompaction` / `appendCustom` / `getCustomEntries` / `getEntry` / `fork` / `list`。
3. [x] `packages/cli/src/agent-session.ts`：
   - 保存 `streamFn`，`compact`、自动压缩（prompt 开头、一次）、`reloadContextFromSession`、`branchTo`、`forkSession`、`lastCompactionError`。
4. [x] `packages/cli/src/interactive/controller.ts`：异步 `runCommand`；`/compact`、`/fork`、`/branch <entryId>`、`/tree`、`/help` 更新。
5. [x] 测试：
   - `compaction.test.ts`：token 估算、transcript 截断/省略、摘要消息；
   - `session-manager.test.ts`：v2 header、unknown opaque、断链报错、compaction 重建与非法边界、两次 compaction、custom、fork 全 entry 复制、list、reopen 一致；
   - `agent-session.test.ts`：手动压缩、摘要失败零副作用、自动压缩阈值与只压缩一次、branch/fork 后上下文同步；
   - `interactive/controller.test.ts`：`/compact`、`/fork`、`/branch`、`/tree` 命令与 `/help`。
6. [x] 文档同步：`README.md`、`docs/architecture.md`、`docs/upgrade/outline.md`、`docs/upgrade/README.md`、`docs/changes/README.md`、`.agents/memory/decisions.md`。
7. [x] 门禁：`bun run format`、`bun run format:check`、`bun run check` 全绿。
8. [x] 用 Kern（OpenCode Go / DeepSeek V4.1 Flash）只读 review，并按合理发现补强并发互斥/中止超时/失败零副作用/token 估算等（见 design.md「Review 后补强」，282 pass）。

## 验收命令

```bash
bun run format
bun run format:check
bun run check
```

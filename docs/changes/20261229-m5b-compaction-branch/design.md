# Design: M5b 上下文压缩（Compaction）与会话分支

> change-id：`20261229-m5b-compaction-branch` · 日期：`2026-12-29`

## 技术设计

### 1. `SessionEntry` 与版本（`packages/cli/src/session-manager.ts`）

```ts
export const SESSION_VERSION = 2

interface SessionEntryBase {
  id: string
  parentId: string | null
  timestamp: string
}

export type SessionEntry =
  | (SessionEntryBase & { type: 'message'; message: AgentMessage })
  | (SessionEntryBase & {
      type: 'compaction'
      summary: string
      firstKeptEntryId: string | null
      tokensBefore: number
    })
  | (SessionEntryBase & { type: 'custom'; customType: string; data: unknown })
  | (SessionEntryBase & { type: 'model_change'; provider: string; modelId: string })
  | (SessionEntryBase & { type: 'branch_summary'; fromId: string; summary: string })
  | (SessionEntryBase & { type: 'label'; targetId: string; label?: string })
  | (SessionEntryBase & {
      type: 'unknown'
      originalType: string
      raw: Record<string, unknown>
    })
```

- 读取：`parseHeader` 仅接受 `version: 1` / `2`；`parseEntry` 先校验公共骨架 `id / parentId / timestamp`，已知类型校验各自字段，未知 `type` 转为 `type: 'unknown'` 的 opaque entry（保留 `originalType` 与原始对象 `raw`），继续留在树中但不产出模型消息。
- 树完整性：`applyEntry` 拒绝重复 id 与「非 null `parentId` 指向不存在 entry」；`getBranch` 对未知 leaf、断链、环显式报错；`buildMessages` 只消费 `message` entry。
- 写入口：
  - `appendMessage(message)`（已有）
  - `appendCompaction(summary, firstKeptEntryId, tokensBefore)`：追加前校验 `firstKeptEntryId` 必须为 `null` 或位于当前分支上的安全边界消息，且其间不含任何 `compaction` entry（即在上一次压缩点之后）。
  - `appendCustom(customType, data)` / `getCustomEntries(customType?)`
  - `getEntry(id)`
- `fork()`：新建同目录新文件（新 header id/timestamp/`parentSession`），把 active branch 的全部 entry（保留 id/parentId 链，含 compaction / custom / unknown，unknown 用 `raw` 序列化）按序写入并返回打开后的新 `SessionManager`；内存会话返回复制 active branch 的新内存会话。
- `SessionHeader` 增加可选 `parentSession?: string`（fork 时写入）。
- `SessionManager.list(cwd, { dir?, onInvalid? })`：读取 `<sessionsDir>/<encoded-cwd>/*.jsonl`，解析 header 并按 `header.cwd` 匹配，返回 `{ file, header, mtimeMs }[]` 按 mtime 降序（稳定 tie-break），损坏/空文件回调 `onInvalid` 后跳过。

### 2. 上下文重建（`buildMessages`）

1. `branch = getBranch(leafId)`。
2. 找最后一个 `compaction` entry（下标 `c`）；若不存在，直接返回全部 `message` entry 的消息。
3. 若存在：
   - 输出一条合成 `user` 消息：`content: [{ type: 'text', text: '前情摘要：\n' + summary }]`，timestamp 取 compaction entry 时间（非法回退当前时间）。
   - `keptStart = c`；若 `firstKeptEntryId !== null`：必须能在 `branch[0..c-1]` 找到，且指向 `role` 为 `user` 或 `assistant` 的 `message` entry（不能是 `toolResult` 或非 message）；并且 `branch[keptStart..c-1]` 中不得再出现 `compaction` entry（遵守「新保留起点在上次压缩点之后」）。
   - 依次输出 `branch[keptStart..c-1]` 与 `branch[c+1..]` 中的 `message` entry。
   - 任何非法 `firstKeptEntryId` 直接抛出可诊断错误，不静默降级。

### 3. 压缩辅助（`packages/cli/src/compaction.ts`，纯函数）

- `COMPACTION_SUMMARY_PREFIX = '前情摘要：\n'`。
- `createCompactionSummaryMessage(summary, timestamp)`。
- `estimateTextTokens(text)` / `estimateMessageTokens(message)` / `estimateMessagesTokens(messages)`：CJK 每字符约 1 token，其它字符约 3.5 字符/token 向上取整（粗略估算）。
- `renderTranscriptForSummary(messages, maxChars)`：把消息渲染成带角色标记的纯文本；跳过 thinking、error/aborted 与空 assistant；工具输出每条截断 2000 字符（按码点避免切断 surrogate）；从最新消息往前累积到 `maxChars` 上限，更早消息用 `[更早内容已省略]` 占位。
- `computeSummaryInputBudget(contextWindow)`：`Math.max(2000, Math.min(24_000, Math.floor(contextWindow * 0.25 * 3.5)))`（contextWindow <= 0 时 24,000）。
- `SUMMARIZE_SYSTEM_PROMPT`：要求输出用户目标、已做改动（文件路径）、工具关键结果、未完成事项、下一步计划；`SUMMARY_MAX_TOKENS = 2048`。

### 4. `AgentSession`（`packages/cli/src/agent-session.ts`）

- 保存 `private readonly streamFn`。
- `compact(options?: { signal?: AbortSignal }): Promise<CompactionResult>`：
  1. 运行中抛错；取 active branch，按以下规则选边界：
     - 上一次 compaction 之后的 `message` entry 从后往前估算 token，保留预算 `contextWindow > 0 ? Math.min(8000, Math.max(500, Math.floor(contextWindow * 0.25))) : 8000`；
     - 预算内最早的保留消息若不是安全边界（`toolResult`），向前回退到最近的 `user` / `assistant` 消息，但不得跨过上一次 compaction；
     - 若保留区从该分支第一条有效内容开始（没有更早内容可压缩），改选 `firstKeptEntryId: null`（全部压缩）；若上一次 compaction 之后没有任何消息则抛「无可压缩内容」。
  2. 用 `buildMessages()` 得到有效消息，切出边界之前的消息（`firstKeptEntryId` 对应消息之前；`null` 则全部）作为 `toSummarize`；若为空抛错。
  3. 渲染 transcript，调用 `streamFn(model, { systemPrompt: SUMMARIZE_SYSTEM_PROMPT, messages: [summaryUserMessage] }, { signal, maxTokens: 2048, reasoningEffort: 'off' })`，等待 `stream.result()`（竞速 abort / 默认 120s 超时）；`stopReason` 为 error/aborted/`length` 或内容为空则抛错。
  4. 成功后才 `sessionManager.appendCompaction(...)` 并 `reloadContextFromSession()`；返回 `{ summary, firstKeptEntryId, tokensBefore }`。任何失败都不改变会话文件与内存状态。
- 自动压缩：`prompt()` 开始且空闲时，若 `contextWindow > 0` 且 active branch 中「最后一次 compaction 之后」的最后一条有效 assistant 消息 `usage.input + cacheRead + cacheWrite > contextWindow * 0.75`，调用一次 `compact()`；失败记录 `lastCompactionError` 并继续正常 prompt。
- `reloadContextFromSession()`：运行中抛错；否则 `agent.state.messages = sessionManager.buildMessages()`。
- `branchTo(entryId)`：运行中抛错；`sessionManager.setLeaf(entryId)` + `reloadContextFromSession()`。
- `forkSession()`：运行中抛错；`sessionManager = sessionManager.fork()` + `reloadContextFromSession()`；返回新 `SessionManager`（含 `getSessionFile()` 供 UI 展示）。
- `startNewSession()` 保持已实现行为。

### 5. TUI 命令（`packages/cli/src/interactive/controller.ts`）

- `submit` 内 `await this.runCommand(text)`；`runCommand` 改为 `async`。
- `/compact`：空闲时 `await session.compact()`，成功显示「上下文已压缩」overlay（保留起点、压缩前估算 token、摘要前 160 字）；失败显示「无法压缩」。
- `/fork`：空闲时 `session.forkSession()`，显示新会话文件路径（或内存会话）；保留当前渲染历史。
- `/branch <entryId>`：空闲时 `session.branchTo(entryId)`；成功后清空渲染 entries 并提示上下文已从该节点重建（8 位 hex 来自 `/tree`）。
- `/tree`：只读展示 `getAllEntries()`，每条显示 `●/○ 标记（是否在当前 active branch）+ 8 位 id + 类型摘要`（message 角色/截断文本、compaction 摘要、custom 类型、unknown 原始类型）；overlay 自动滚动。
- `/help` 补四行命令说明。

## 层边界符合性说明

- 依赖方向是否符合 `cli → agent → ai`？是。本次仅改 `packages/cli`，`@kern/agent` / `@kern/ai` 零改动；压缩复用现有 `Agent.state.messages` setter 与 `streamFn`。
- 扩展是否放在 `cli` 或独立包而非污染 `agent` / `ai`？是，会话协议与压缩都在 `cli`。
- 新增了哪些 `AgentLoopConfig` 字段？无。
- 新增运行时依赖？无。

## 涉及文件清单

- 修改：
  - `packages/cli/src/session-manager.ts`
  - `packages/cli/src/agent-session.ts`
  - `packages/cli/src/interactive/controller.ts`
  - `packages/cli/src/session-manager.test.ts`
  - `packages/cli/src/agent-session.test.ts`
  - `packages/cli/src/interactive/controller.test.ts`
  - `README.md`、`docs/architecture.md`、`docs/upgrade/outline.md`、`docs/upgrade/README.md`、`docs/changes/README.md`、`.agents/memory/decisions.md`
- 新增：
  - `packages/cli/src/compaction.ts`
  - `packages/cli/src/compaction.test.ts`
  - `docs/changes/20261229-m5b-compaction-branch/{proposal,design,tasks}.md`
- 删除：无。

## 文档同步点

- `docs/architecture.md`：4.1 SessionManager（SessionEntry 类型、v2、compaction 重建、fork/list/custom）、4.4 AgentSession（compact/reload/branch/fork）、4.6 TUI 斜杠命令。
- `README.md`：TUI 按键与斜杠命令表补 `/compact` `/fork` `/branch` `/tree`；会话格式说明版本 2。
- `docs/upgrade/outline.md` / `README.md`：M5b 状态改为已完成（标注 v1 限制与后续可选项）。
- `docs/changes/README.md`：归档本 change-id。

## Review 后补强（2026-12-29，Kern 自评审）

- **并发与中止**：`compact()` 入口快照 `sessionManager` / `leafId`，用 `compacting` 互斥标记让 `prompt` / `compact` / `branchTo` / `forkSession` / `startNewSession` 在压缩期间显式拒绝；`await` 后重校验 session、leaf 与 `isStreaming` 再写入。`compact()` 支持 `signal`、默认 120s 超时，`AgentSession.abort()` 会中止摘要请求。
- **失败零副作用**：`stopReason: 'length'` 摘要判失败；`waitForSummaryResponse` 竞速 result / abort / timeout；`appendEntry` 改为先写盘成功再更新内存；`branchTo` 先算 `buildMessages(entryId)` 再 `setLeaf`。
- **正确性细节（含第二轮 review 补强）**：待摘要消息改用 `buildMessages(boundaryEntry.parentId)`（去掉对象引用 indexOf）；`shouldAutoCompact` 在固定开销（`used - 消息估算`）本身超过 75% 阈值时跳过，避免每轮重复压缩；边界若为 assistant 必须校验其所有 `toolCall` 在保留区内有匹配 `toolResult`，否则报错；摘要请求显式 `reasoningEffort: 'off'`（CLI 包装仅在调用方未指定时才注入全局思考档位）；自动压缩失败由 controller 以「自动压缩失败」overlay 展示；v1 会话文件追加 v2 专用 entry 前将 header 升级为 `version: 2`；`parseEntry` 校验 message 对象与 assistant/toolResult content 数组；`appendCompaction` 校验 `tokensBefore` 为非负有限数；`SessionManager.list` 只读 header 首行，不 `readFileSync` 整份长会话。
- **OpenCode 会话头生命周期**：CLI 使用可变 provider headers 容器，每次请求前根据当前 `session.sessionManager.header.id` 刷新 `x-opencode-session`，`/new` `/fork` 后自动切到新会话 id；`--list-models` 复用同一 header 构造（User-Agent + OpenCode 会话头）。
- **UI 与估算**：TUI 压缩期间显示 `正在压缩上下文…` 并阻止并发提交，Esc 取消；`/tree` 等命令异常统一转 overlay；token 估算区分 CJK（约 1 token/字）与其它字符（3.5 字符/token）；摘要预算按 token 窗口 × 25% × 3.5 换算字符；transcript 按码点截断且不误加省略前缀。

## 风险与已知坑

- 一次 prompt 内的多轮工具调用没有空闲点，中途超窗仍可能发生；v1 文档写明，后续再用 `transformContext` 做飞行中压缩。
- 保留区预算与 token 估算都是粗估（字符 / 3.5），阈值判断自动压缩用最后 assistant 的真实 usage，避免估算误差；手动 `/compact` 的保留边界估算仅影响保留多少。
- `/branch` 切叶只在内存，直接退出重开会回到文件最后一行；由 `/tree` + `/branch` 重新选择。
- 摘要请求会消耗一次模型调用额度；失败需保证零副作用（先完整拿到摘要与合法边界后再追加 entry）。
- 旧 CLI 无法读取 v2 会话文件属于已知限制，README 说明。

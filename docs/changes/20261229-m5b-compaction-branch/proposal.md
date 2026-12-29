# Proposal: M5b 上下文压缩（Compaction）与会话分支

> change-id：`20261229-m5b-compaction-branch` · 日期：`2026-12-29` · 状态：已确认（用户已授权开始开发与测试）

## 背景与问题

- 当前 `SessionManager` 只有 `message` 一种 entry，`buildMessages` 只是把 active branch 上的消息线性取出；长会话会持续膨胀直到超过模型上下文窗口，没有压缩能力。
- 会话文件已有 `id/parentId` 树结构与 `setLeaf` / `getBranch`，但 CLI/TUI 还没有暴露 `/branch`、`/fork`、`/tree`，切分支后内存里的 `agent.state.messages` 也不会同步重建。
- `SessionManager` 对未知 entry 类型直接抛错、对断链静默截断，扩展 entry（`compaction` / `custom`）还没有落点。

## 目标与非目标

- 目标：
  - 扩展 `SessionEntry`：`message` / `compaction` / `custom` 为 M5b 生产类型；`model_change` / `branch_summary` / `label` 仅保留联合类型（reserved，不生产）；未知类型保留 opaque entry 留在树里；`SESSION_VERSION` 升到 2，读取兼容 v1/v2。
  - `buildMessages` 支持按最后一个 `compaction` entry 重建上下文：摘要（`role: 'user'` 的「前情摘要」消息）+ `firstKeptEntryId` 起的保留区间 + compaction 之后的后续消息；非法 `firstKeptEntryId` 显式报错。
  - 手动 `/compact` 与空闲时自动压缩（阈值 `usage.input + cacheRead + cacheWrite > contextWindow * 0.75`）；摘要请求渲染纯文本 transcript、截断工具输出、不传 tools、不落盘；失败不改变任何会话状态。
  - `AgentSession` 提供 `compact()`、`reloadContextFromSession()`、`branchTo(entryId)`、`forkSession()`；`prompt()` 开头检查并触发一次自动压缩。
  - TUI 斜杠命令 `/compact`、`/fork`、`/branch <entryId>`、`/tree`，并更新 `/help`。
  - `SessionManager.fork()` 复制 active branch 的**全部 entry** 到新文件；`appendCustom` / `getCustomEntries` 提供插件持久化通道；`SessionManager.list(cwd)` 提供按 mtime 的会话发现（供后续 `--continue` 使用）。
- 非目标（明确不做，防止范围蔓延）：
  - 不改 `@kern/ai` 与 `@kern/agent` 循环与协议。
  - 不做压缩飞行中热替换（只在 Agent 空闲时压缩与重建上下文）；不做后台异步压缩。
  - 不做 `--continue` CLI 参数（仍属 P2 M4a）、不做 `/branch` 的 leaf 持久化指针（切换后直接退出重开会回到文件最后一行，文档写明）。
  - 不实现完整 ExtensionAPI 的 `appendEntry` 接线（P3 M4b）；M5b 只提供 SessionManager 侧的 custom 读写与读回测试。
  - 不生产 `model_change` / `branch_summary` / `label`；不内置原生 Anthropic 等协议 Provider（D15）。

## 方案选型

- **上下文替换**：在 `AgentSession` 维护唯一事实来源 `SessionManager`，压缩/切叶/fork 后调用 `reloadContextFromSession()` 将 `agent.state.messages` 同步为 `sessionManager.buildMessages()`（仅空闲允许）。不选「在 `transformContext` 里异步压缩」：涉及飞行中热替换与并发状态，M5b 不需要。
- **摘要生成**：直接用注入的 `streamFn` 发一次独立 `Context`（system prompt + 单条 user transcript），复用当前连接/模型，设置 `maxTokens` 上限；预先将消息渲染为纯文本并截断工具输出，避免孤儿 `toolResult` 与巨型工具输出超窗。
- **保留区选择**：从 active branch 最近的消息向前按 token 估算累积，保留预算取 `min(8000, contextWindow * 25%)` tokens；边界必须回退到安全边界（`user` 或 `assistant` 消息，不能是 `toolResult`），且必须在上一次 compaction entry 之后；无安全边界且无更早内容时允许 `firstKeptEntryId: null`（全部压缩）。

## 影响面清单（精确到 monorepo 包）

- `packages/ai`：不涉及（Usage 语义已在 P0 修复）。
- `packages/agent`：不涉及。
- `packages/cli`：
  - `src/session-manager.ts`：entry 类型扩展、v2 版本、parse unknown opaque、树完整性校验、compaction/custom append、compaction 版 `buildMessages`、`fork()`、`list()`。
  - 新增 `src/compaction.ts`：摘要消息构造、token 估算、transcript 渲染、摘要 prompt 常量。
  - `src/agent-session.ts`：`compact()`、自动压缩、`reloadContextFromSession()`、`branchTo()`、`forkSession()`、保存 `streamFn`。
  - `src/interactive/controller.ts`：`/compact`、`/fork`、`/branch`、`/tree` 命令与 `/help`、异步 `runCommand`。
  - 测试：`session-manager.test.ts`、`agent-session.test.ts`、`interactive/controller.test.ts`、新增 `compaction.test.ts`。
- 新增 workspace 包 / 插件：不涉及。
- 文档与索引：`docs/changes/20261229-m5b-compaction-branch/{proposal,design,tasks}.md`、`docs/changes/README.md`、`README.md`、`docs/architecture.md`、`docs/upgrade/outline.md`、`docs/upgrade/README.md`、`.agents/memory/decisions.md`。

## 验收标准

- `bun run check` 全绿（typecheck + lint + format:check + test）。
- 新增测试覆盖：
  - 树：setLeaf 后追加不影响旧分支字节；未知 entry 保留在树中且可继续追加；断链显式报错。
  - compaction：单次/两次 compaction 的 `buildMessages` 重建正确；非法 `firstKeptEntryId`（不在分支 / 指向 `toolResult` / 早于上次 compaction）报错；重开会话结果一致。
  - AgentSession：手动压缩落盘并重建上下文；摘要失败不改任何状态且后续 prompt 正常；自动压缩阈值触发且只压缩一次；branch/fork 后 `agent.state.messages` 与 `buildMessages()` 一致。
  - CustomEntry 不进入模型消息，但 `getCustomEntries` 可读回。
  - TUI 命令 `/compact` / `/fork` / `/branch` / `/tree` 的最小白盒测试。

# 会话进阶：树形分支、Fork 与 Compaction 方案

> 当前第一版已实现：JSONL header + `id` / `parentId` 的消息树，`SessionManager` 内部已有 `setLeaf` / `getBranch` / `buildMessages`；`/new` 已改为开启新会话文件并切换 `SessionManager`（旧文件保留），修复了继续追加到旧 leaf 导致恢复时旧对话复活的问题。
> **2026-12-29 M5b 已实现**：SessionEntry v2（message / compaction / custom / reserved / opaque unknown）、compaction 上下文重建、空闲自动/手动压缩、`/compact` `/fork` `/branch` `/tree`、`SessionManager.fork/list/getCustomEntries`；change 归档见 `docs/changes/20261229-m5b-compaction-branch/`。**Kern 自评审后补强**：压缩互斥标记 + 入口快照/await 后重校验（防并发 `/new` / 切分支期间串写）、压缩可 `abort()` / 默认 120s 超时、`stopReason: length` 摘要判失败、待摘要上下文改按 `buildMessages(parentId)` 计算、固定开销超阈值时跳过自动压缩、TUI 压缩中进度与 Esc 取消/命令异常兜底、`appendEntry` 先写盘后改内存、非法 message 解析校验、v1 文件追加 v2 entry 时 header 升级、CJK token 估算与摘要预算修正。`--continue` 已在 P2 M4a（D17）实现（`-c` / `--continue`，与 `--session` 互斥，损坏文件跳过告警）。仍未做（属后续）：完整 ExtensionAPI 的 `appendEntry` 接线（P3 M4b）、leaf 持久化指针、飞行中压缩。
> 本文为 2026-12-27 review 后的修订版：先明确阻塞级契约，再进入 M5b 实现。**compaction 完全在外层用现有 `transformContext` / `reloadContextFromSession` 实现，不需要改 `agent` 循环。**
> 范围决定：M5b 先落 `compaction` + `custom` entry；`model_change` / `branch_summary` / `label` 在联合类型中保留为 reserved，暂不生产。`model_change` 与此前“只做启动时模型切换、不做运行时切换”的决策冲突，未来若启用需在 `decisions.md` 记录修订。

## 一、为什么要用 `id/parentId` 而不是数组（回顾 PI）

线性历史有一个根本矛盾：**回退或修改旧消息后，旧历史要不要丢？**

- 线性覆盖写 → 旧尝试丢了，无法对比「方案 A 失败了退回重试方案 B」。
- `id/parentId` 树 → 所有历史 entry 都在同一个 `.jsonl` 里追加（append-only 文件对中断恢复极其友好），「当前在哪」只是由 `leafId` 指向树上的某个节点决定的。换 `leafId` 就是换分支，**历史文件永远不删旧行**。

结构示意（就是当前文件格式已经支持的）：

```text
[header]
   └─ [user 1] ── [assistant 1] ── [toolResult] ── [assistant 2]
                                      └─ [user: 换个思路] ← 新分支的叶节点 leafId
```

## 二、`SessionEntry` 扩展与树完整性

### 2.1 公共基类与联合类型

所有 entry（无论是否消息）必须共享同一骨架：

```ts
interface SessionEntryBase {
  type: string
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
  // reserved（M5b 不生产，仅预留联合类型位置）：
  | (SessionEntryBase & { type: 'model_change'; provider: string; modelId: string })
  | (SessionEntryBase & { type: 'branch_summary'; fromId: string; summary: string })
  | (SessionEntryBase & { type: 'label'; targetId: string; label?: string })
```

- `CustomEntry` 是给插件用的持久化通道（如 todo / git-snapshot），留在 active branch 上供插件读，但**永远不转成模型消息**（`buildMessages` 过滤非消息 entry）。
- **未知 entry 不能静默丢弃**：读取时先解析公共骨架，未知 `type` 保留为 opaque entry 留在树里（不产出模型消息）。否则旧版 CLI 跳过中间 entry 会断掉 `parentId` 链，后续消息全丢或成为孤儿。`buildMessages` 只消费 `type === 'message'`。
- **版本策略**：M5b 将 `SESSION_VERSION` 升到 `2`；`open` 同时接受 `version: 1` 与 `2`，新文件写 `2`。v1 文件读取后可在内存中升级，下一次写入新 entry 时文件自然成为 v2 结构；旧 CLI 无法读取 v2 属于已知限制，需在 README 说明。

### 2.2 树操作不变量

- `getBranch(leafId)` 沿 `parentId` 回溯时必须校验每个 `parentId` 都存在；遇到断链应显式报错（或返回可诊断错误），**不能静默截断**。
- `appendMessage` 的 `parentId` 必须指向当前存在的 `leafId`（或 `null` 作为根）；`/new` 通过新会话文件避免在同一文件里制造多根。
- 当前 `parseEntry` 对未知 type 直接抛错，M5b 改为上述 opaque 保留策略，并补树完整性测试。

## 三、上下文重建算法（对齐 PI `buildSessionContext`）

给定当前 `leafId`：

1. 从 `leafId` 沿 `parentId` 走到根，得到完整分支 `pathEntries`，再 `reverse` 成从旧到新。
2. 找到 `pathEntries` 中**最后一个** `CompactionEntry`（记为 `comp`）。如果没有，直接进入第 4 步。
3. 若有压缩点，最终选出的消息来源为：
   - 先注入压缩点本身的摘要（转成一条内部消息：`{ role: 'user', content: '前情摘要：\n' + comp.summary }`）；
   - 再拼上 `comp.firstKeptEntryId` 指向的那条 entry **及之后、但在 compaction entry 之前**的消息；
   - 再拼上 compaction entry **之后**的所有消息。
   （`compaction` 之前的原始消息不再送给模型，但仍完整保存在 JSONL 里，UI 历史照样能看。）
4. 最后按顺序提取各 entry 的消息（`message` → `message`），非消息 entry 不产出模型消息。

### 3.1 `firstKeptEntryId` 安全边界（阻塞级）

模型消息里 `assistant(toolCall)` 必须紧跟它的 `toolResult`，不能出现孤儿 tool result。因此：

- `firstKeptEntryId` 只能是**安全边界**：一个 `user` 消息，或一个不带 pending toolResult 的 `assistant` 消息；实际就是「按完整 turn（assistant + 它的全部 toolResult）为单位切」，**不能指向 `toolResult`，也不能把 `assistant(toolCall)` 吃掉却保留其 `toolResult`**。
- `firstKeptEntryId` 必须存在于当前分支且是 compaction entry 的祖先；不合法时**显式报错或降级为不压缩**，禁止静默拼出坏上下文。若边界指向 `assistant`，其所有 `toolCall` 必须在保留区内有匹配的 `toolResult`，否则报错（`assistant toolCall ... has no matching toolResult`）。
- 允许「全部压缩」时用 `firstKeptEntryId: null` 表示不保留原始消息，只保留摘要 + compaction 之后的新消息。

### 3.2 多次 compaction 不变量（阻塞级）

- 新 `firstKeptEntryId` 必须位于**上一次 compaction entry 之后**（或至少保证保留区间不早于上次压缩点），避免把上一次已摘要掉的老消息重新捡回来。
- **摘要输入必须基于 `buildMessages()` 重建后的有效上下文**（已含上次 summary + 保留区 + 后续消息），而不是原始分支 entry；否则第二次压缩既浪费 token，又可能复活旧历史。

## 四、Compaction 触发与摘要生成（0 改动 `agent`）

### 4.1 Usage 语义统一（阻塞级，先修代码）

当前 `openai-compatible.ts` 把 `usage.input` 设为 `prompt_tokens`（OpenAI/DeepSeek 的 `prompt_tokens` 已包含缓存命中），而 `stats-provider.ts` 又按 `input + cacheRead + cacheWrite` 计算上下文占比，导致缓存 token 被重复计算。统一约定（已在 `packages/ai/src/types.ts` 注释与 Provider 映射中落地）：

- **`input` = 非缓存输入 token**；`cacheRead` / `cacheWrite` 单独计。
- `totalTokens = input + output + cacheRead + cacheWrite`（`input` 为非缓存输入，缓存读写单列）。
- OpenAI-compatible 映射：`cacheRead = cached_tokens ?? prompt_cache_hit_tokens ?? 0`，`input = max(0, prompt_tokens - cacheRead)`。
- 自动压缩阈值取当前 active 分支中**最后一条有效（非 error/aborted）assistant 消息的 usage**（持久化在消息里，恢复会话后也能拿到）；`contextWindow <= 0` 时禁用自动压缩。

### 4.2 触发与节奏

- 当 `lastInputTokens = usage.input + usage.cacheRead + usage.cacheWrite > contextWindow * 0.75`（或手动 `/compact`）时触发。
- **空闲检查放在 `AgentSession.prompt()` 开头（重建上下文后）**；每次空闲最多触发一次压缩，压缩后若仍高于阈值也不在同一次空闲内循环压缩。
- v1 限制：一次 prompt 内 Agent Loop 可能连续跑很多轮工具，中途没有 idle 点，长任务仍可能超窗；此限制写入文档，后续再考虑 `transformContext` 内异步后台压缩。
- 摘要失败 / abort 时**不写 `CompactionEntry`、不改任何状态**，记录错误并继续正常对话。

### 4.3 摘要请求构造（阻塞级）

`models.complete(model, { systemPrompt, messages: 原始区间消息 })` 直接把原始 `Message[]` 发出去有隐患：区间可能从工具周期中间开始、工具输出巨大、包含 thinking / error / aborted 等不可回放内容。改为：

- 输入用「把有效消息渲染成纯文本 transcript」的方式：角色、文本、工具调用与工具结果序列化成可读文本；每条 tool 输出截断（建议 2,000 字符）、总输入预算封顶（建议取模型窗口的 25% 或固定 24,000 字符，二者取小）。
- 摘要请求**不传 tools**、显式 `reasoningEffort: 'off'`（避免全局 --reasoning-effort 把 2048 token 预算耗在思考上）、不写会话文件、不进入 TUI 统计 / 上下文统计，携带 `AbortSignal`；默认 120s 超时，`stopReason: length` 视为失败；自动压缩失败由 TUI 以「自动压缩失败」overlay 提示。
- 默认沿用当前连接与当前模型（v1 不做摘要模型配置）；设置 `maxTokens` 上限（建议 1,024~2,048），避免摘要本身超长。
- 摘要 prompt 明确要求：用户目标、已做改动（文件路径）、工具执行关键结果、未完成事项、下一步计划。
- 生成 `CompactionEntry` 后通过 `SessionManager` 落盘到当前叶子之后，再调用 `reloadContextFromSession()`。

## 五、让运行中的 Agent 换上下文（二选一已定）

两种方案混写会带来歧义，M5b 只选**空闲时替换**：

- 新增 `AgentSession.reloadContextFromSession()`：仅在 Agent 空闲时调用，执行 `agent.state.messages = sessionManager.buildMessages()`；运行中调用应拒绝（或排到 `agent_end`，v1 先拒绝并提示等待）。
- 调用时机：`compaction` 写入后、`/branch` 切叶后、`/fork` 切换会话文件后。
- `/new` 已按“新会话文件”语义修复：`AgentSession.startNewSession()` 创建新 `SessionManager`（同目录新文件，旧文件保留；内存会话仍为内存）并 `agent.reset()`，不再让新消息挂在旧 leaf 下。
- 现有 `AgentSession` 的 `convertToLlm` 仍负责过滤不可回放消息（error / aborted / 空 assistant）；`transformContext` 负责压缩 / 扩展注入，顺序见 `plugin-system.md`。

## 六、命令与操作语义

| 命令 | 行为 | 约束 / 细节 |
| --- | --- | --- |
| `--continue` | 在 `~/.kern/sessions/<encoded-cwd>/` 找当前 cwd 最新 `.jsonl` 打开 | 按 `header.cwd` 匹配、按 mtime 降序（稳定排序）；跳过空/损坏文件并 stderr 提示；无匹配时新建会话并提示；与 `--session` 同时传报错；`--cwd` 显式指定时以该 cwd 为准；`SessionManager.list(cwd)` 返回 `{ file, header, mtime }[]` |
| `/new` | 新建会话文件并清空上下文（旧文件保留） | 运行中拒绝；已实现 `startNewSession()`；重开旧文件不会复活新消息，重开新文件不会包含旧对话 |
| `/fork` | 复制当前 active branch 到新 `.jsonl`（header 可记 `parentSession`）并切到新会话 | **必须复制 active branch 上的所有 entry**（message + compaction + custom 等，保留 id/parentId 链），不能只复制 message，否则 `firstKeptEntryId` 引用和插件状态会断；运行中禁止 |
| `/branch <entryId>` | 在当前文件内把 `leafId` 切到历史节点并 `reloadContextFromSession()` | 运行中禁止；leaf 切换仅在内存，直接退出重开会回默认最后一行（需文档写明）；entryId 使用 `/tree` 展示的 8 位 hex |
| `/tree` | 展示分支树并选择节点跳转 | 必须显示 entry id 或可复制片段，否则 `/branch <entryId>` 无法使用；非消息 entry 也要可见 |
| `/compact` | 手动压缩当前分支 | 运行中禁止；压缩前校验安全边界；失败不改变会话状态 |

## 七、`CustomEntry` 与扩展读回 API

- `CustomEntry` 依赖 M5b 的 entry 类型扩展，故完整插件持久化排在 M5b 之后。
- `ExtensionAPI.appendEntry(customType, data)` 写入当前 leaf 之后的 custom entry；需配套读接口（建议 `SessionManager.getCustomEntries(customType?)` 与 `ExtensionContext` 暴露只读查询），否则插件无法形成读写闭环。
- 验收要求：`CustomEntry` 不出现在 `buildMessages()` 中，但扩展能通过 `sessionManager` 读回自己的 `data`。

## 八、验收测试清单

- 长分支中途 `setLeaf` 到旧节点后追加消息，旧分支 entry 仍在文件里且字节不变（append-only 断言）；
- 模拟两次 compaction，验证 `buildMessages` 只用最新一个 compaction 的 summary + 保留区间 + 后续消息，且第二次压缩的保留区不与第一次重叠、旧压缩点之前的消息不复活；
- `firstKeptEntryId` 非法（不在分支 / 指向 `toolResult` / 指向 compaction 之后）时显式报错或降级不压缩；
- compaction 后的会话文件关掉重开（`SessionManager.open`），`buildMessages` 结果一致；
- 摘要请求失败（Provider error / abort）后会话没有任何变化；
- 压缩 / branch / fork 后 `agent.state.messages` 与 `sessionManager.buildMessages()` 一致；
- unknown entry 落在分支中间/叶子上时树依然完整可追加，`buildMessages` 忽略 opaque entry；
- Usage 语义（OpenAI 缓存 token 不重复计入上下文）与阈值计算测试；
- `/new` 后重开旧会话文件不包含新消息，重开新会话文件不包含旧消息；
- `CustomEntry` 在 `buildMessages` 中不出现，但扩展能读回 `data`。

> 实现前按 spec-first 在 `docs/changes/<change-id>/` 出 proposal / design / tasks 并确认。

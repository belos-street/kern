# 会话进阶：树形分支、Fork 与 Compaction 方案

> 当前第一版已实现：JSONL header + `id` / `parentId` 的消息树，`SessionManager` 内部已经支持 `setLeaf` / `getBranch` / `buildMessages`，只是 CLI 还没暴露分支导航，也没有 compaction。
> 好消息：**compaction 可以完全在外层用现有 `transformContext` 实现，不需要改 `agent` 循环。**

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

## 二、扩展 `SessionEntry`（全部改在 `packages/cli`）

把 `SessionManager` 的单成员联合扩展为：

```ts
export type SessionEntry =
  | SessionMessageEntry       // { type: 'message', message }
  | ModelChangeEntry          // { type: 'model_change', provider, modelId }
  | CompactionEntry           // { type: 'compaction', summary, firstKeptEntryId, tokensBefore }
  | BranchSummaryEntry        // { type: 'branch_summary', fromId, summary }
  | CustomEntry               // { type: 'custom', customType, data } —— 扩展私有状态，不进模型上下文
  | LabelEntry                // { type: 'label', targetId, label? } —— 给历史节点打书签
```

对齐 PI 的两个要点：

1. **`CustomEntry` 是给插件用的持久化通道**：比如 todo 插件把列表存成 `customType: 'todo'`，Git 快照插件把 commit hash 存成 `customType: 'git-snapshot'`。它们留在 active branch 上供插件读，但**永远不转成模型消息**（`buildMessages` 过滤掉非消息 entry）。
2. **`SessionHeader.version` 保持 1 或升到 2**：新字段只对已知的 `type` 分支生效；读取未知 `type` 时 PI 是尽量宽容还是报错？我们当前对未知 type 抛错，建议演进为「未知非核心 entry 跳过并 warning（向前兼容未来插件加的 entry）」，避免旧版 CLI 打不开新版写了 custom entry 的会话。

## 三、上下文重建算法（对齐 PI `buildSessionContext`）

给定当前 `leafId`：

1. 从 `leafId` 沿 `parentId` 走到根，得到完整分支 `pathEntries`，再 `reverse` 成从旧到新。
2. 找到 `pathEntries` 中**最后一个** `CompactionEntry`（记为 `comp`）。如果没有，直接进入第 4 步。
3. 若有压缩点，最终选出的消息来源为：
   - 先注入压缩点本身的摘要（转成一条内部消息：`{ role: 'user'/'system', content: '前情摘要：\n' + comp.summary }`）；
   - 再拼上 `firstKeptEntryId` 指向的那条 entry **及之后、但在 compaction entry 之前**的消息；
   - 再拼上 compaction entry **之后**的所有新消息。
   （`compaction` 之前的原始消息不再送给模型，但仍完整保存在 JSONL 里，UI 历史照样能看。）
4. 最后按顺序提取各 entry 的消息（`message` → `message`），非消息 entry 不产出模型消息。

## 四、Compaction 触发与生成（0 改动 `agent`）

### 1. 上下文大小估算（极简版）

不要急着引入 tokenizer 依赖。两个信号就够：

- 模型响应自带 `usage.input + usage.cacheRead`：上一次模型请求的输入 token 数就是**最真实的当前上下文长度**！比任何估算器都准。
- 估算增量兜底：`estimateTokens(text)` 用 `Math.ceil(text.length / 3.5)` 粗估（中文偏多时可调低除数）。

当 `lastInputTokens > model.contextWindow * 0.75`（或手动 `/compact`）时触发自动压缩。

### 2. 摘要生成与上下文替换

- 用 `models.complete(model, { systemPrompt: SUMMARIZE_PROMPT, messages: 待压缩区间的消息 })` 发起一次独立请求，让模型总结：用户目标、已做的改动（文件路径）、工具执行关键结果、未完成事项、下一步计划。
- 生成 `CompactionEntry` 通过 `SessionManager` 落盘到当前叶子之后。
- **怎么让运行中的 `Agent` 用上压缩后的上下文？**
  - 当前 `Agent` 持有 `state.messages`，而 `AgentSession` 用 `sessionManager.buildMessages()` 作为初始消息。
  - 提供 `session.rebuildContextFromSession()`：把 `AgentSession` 初始化时传入的 `transformContext` 做成「以 `sessionManager.buildMessages()` 重建后的消息替换模型输入」，或者更简单：压缩发生时如果 Agent 空闲，直接更新 `agent.state.messages`（Agent 的 messages 有 setter，会拷贝数组）；如果 Agent 正在运行，排在当前 turn 结束后执行（利用 `subscribe` 监听 `turn_end` 或 `agent_end`）。
  - 自动触发检查放在 `transformContext` 里做标记 → 触发异步后台摘要 → 下一轮请求前替换，是最稳妥的节奏；**M5 先做「空闲时自动/手动压缩」即可**，别第一版就在循环飞行途中换心脏。

## 五、Fork / 切叶 / Resume 命令

| 命令 | 行为 | 实现要点 |
| --- | --- | --- |
| `--continue` | 在 `~/.kern/sessions/<encoded-cwd>/` 找修改时间最新的 `.jsonl` 打开 | `SessionManager.list(cwd)` 返回按 mtime 排序的文件列表（纯 `fs.readdirSync` + `statSync`） |
| `/fork` 或 `--fork <file>` | 复制当前会话分支到新 `.jsonl`（header 可记 `parentSession` 路径），从分叉点继续 | 新建文件写 header，按 active branch 顺序写入原 message entry（重新生成 id/parent 链或保留 id 因为新文件独立） |
| `/branch <entryId>` | 在当前文件内把 `leafId` 切回某个历史节点，下一次 `prompt` 自然长出一条新分支 | `SessionManager` 已有 `setLeaf`；只需把 `leafId` 写进内存（下次启动可默认回文件末尾，或持久化一行内部 pointer 注记） |
| `/tree`（交互模式） | 打印/展示分支树并选择节点跳转 | 纯 CLI 渲染 `getAllEntries()` 按树缩进输出 |

## 六、验收测试清单

- 长分支中途 `setLeaf` 到旧节点后追加消息，旧分支 entry 仍在文件里且字节不变（append-only 断言）；
- 模拟两次 compaction，验证 `buildMessages` 只用最新一个 compaction 的 summary + 保留区间 + 后续消息；
- compaction 后的会话文件关掉重开（`SessionManager.open`），`buildMessages` 结果一致；
- `CustomEntry` 在 `buildMessages` 中不出现，但扩展能通过 `sessionManager` 读回自己的 `data`。

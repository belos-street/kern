# Kern 1.0 系统性审查报告（代码 / 架构 / 测试 / 评测 / 文档 / 发布就绪度）

> 审查日期：2026-12-31 · 审查对象：`main` 当前工作区（HEAD = `151e176`，1.0 全部改动尚未提交，`v1.0.0` tag 尚不存在）
> 运行时：Bun `1.4.2` · 对照基线：[release-1.0.md](file:///Users/belos/code/personal/kern/docs/upgrade/release-1.0.md)、[not-doing.md](file:///Users/belos/code/personal/kern/docs/upgrade/not-doing.md)、[architecture.md](file:///Users/belos/code/personal/kern/docs/architecture.md)、[decisions.md](file:///Users/belos/code/personal/kern/.agents/memory/decisions.md)（D5–D20）、[code-review-dimensions.md](file:///Users/belos/code/personal/kern/.agents/skills/belos-street/reference/code-review-dimensions.md)
> 本文件按你的明确要求放在仓库根目录；其余项目文档仍遵循 `docs/` 唯一目录约定。本次审查**未修改 `packages/`、`evals/` 或任何既有文档，未 commit、未 push**，临时复现脚本、临时会话与测试进程均已清理。

---

## 1. 总体结论

**结论：功能覆盖面已经达到 1.0 候选版（RC）水平，但当前不建议直接提交并打 `v1.0.0` tag。**

一句话画像：**内核边界与外层组装能力（8.8/10）明显跑在异常生命周期与资源管理成熟度（5.2/10）前面，而文档自报进度又跑在了真实实现前面。** 现在的 Kern 是「主路径完成度很高、测试全绿、架构很干净的 1.0 RC」，还不是「取消、异常、子进程退出与上下文恢复同样可信的正式版」。

核心判断依据：

1. **架构红线守住了，这是最值得肯定的部分。** `@kern/ai` / `@kern/agent` 在本次 1.0 中源码零改动（只有版本号改为 `1.0.0`），内核保持 0 运行时依赖、无插件注册表；扩展、MCP、工具、Markdown 全部落在 `cli` / 独立外层包 / `tui`；`cli` 没有直接 import `ink` / `react`；`tui` 没有 import `cli`。
2. **主路径确实能用。** 本次亲测 `bun run check` 378 pass / 0 fail、`eval:validate` 16 任务通过、离线 KernBench mock reliability 2/2 通过、教程示例 01/02 实跑通过；真实 PTY（本地 mock SSE，不碰外部收费 API）确认 TUI 正常流式渲染 Markdown（标题 `#`、粗体 `**` 被正确样式化）、Confirm 按 Esc 能拒绝并继续下一轮模型请求、空闲 `/exit` 退出码为 0。基线目录与指标也证实 DeepSeek 基线确实在含新工具的 1.0 代码上重跑过（轨迹里出现了 `ls` 7 次、`glob` 2 次），不是伪造数字。
3. **但「378 全绿」掩盖了 9 个可稳定复现的 P1 问题**，集中在五类：
   - **事件流与异常补偿失真**：公开 `agentLoop` 异常后流永不闭合；`afterToolCall` 抛错丢失全部 `toolResult`，下一次请求带孤儿 `tool_calls`。
   - **会话数据一致性受损**：慢工具中 `dispose()`、运行中 `/exit`、`branchTo` 到工具调用中间态，都会在磁盘会话里留下没有 `toolResult` 配对的 `toolCall`，恢复后必触发上游 HTTP 400。
   - **取消与中断承诺失效**：bash 超时/中断只杀外层 shell，孙进程残留并占住管道导致工具卡死；自动压缩被 abort 后反而继续发送正式 prompt；Confirm 浮层吞掉 Ctrl+C，外部 `session.abort()` 也无法结束等待确认的循环。
   - **子进程清理可永久挂死**：MCP `close()` 对忽略 SIGTERM 的 server 无限等待，且 `connect()` 失败清理也走同一无兜底分支；CLI `try/finally` 之前的启动异常与第二次 Ctrl+C 会绕过 MCP 清理（已用忽略 stdin EOF 的桩进程实测子进程残留）。
   - **1.0 Must-ship 明确承诺未做却已勾选**：E2 Markdown「可通过简单开关关闭」完全未实现；「长行截断」未实现（只有自动折行）；文档同步被勾选完成，但 README、`upgrade/` 三件套、`not-doing.md`、架构 SVG、`AGENTS.md`、teaching HTML 存在大面积同页或跨页自相矛盾。
4. **发布收尾客观上未完成（与「不允许擅自 commit」规则无关的部分已剔除）。** 1.0 代码未提交、`v1.0.0` tag 未打，符合项目「未经用户明确要求不 commit」的红线，**不作为扣分理由**；真正的发布阻塞是：文档同步虚标完成、KernBench 基线元数据仍指向旧 commit `151e176` 且 `kernDirty: true`、机器门禁（CI / git hooks）实际未启用。

---

## 2. 审查口径、严重度与评分锚点

### 2.1 边界与公允性声明

- **严格尊重项目定位与 `not-doing.md`**：个人使用 + 学习 PI 原理，不追求企业级 SLA。以下明确排除项**没有被当成缺陷扣分**：原生多协议 Provider、多 Agent 编排、完整权限矩阵/审批审计、完整沙箱与越界路径/符号链接穷举、SSRF 全面防护、HTTP/SSE MCP 与 resources/prompts/sampling、自动重连/多模型 fallback、RPC 模式、运行时 `/model` 热切换、崩溃原子写/多进程锁、Windows 跨平台、大规模覆盖率门禁与多模型评测矩阵。
- **判定标准只有一个**：代码是否违背它自己声明的契约（release Must-ship / `design.md` / `architecture.md` / README / 类型与注释承诺），以及是否会在个人日常使用中导致错误数据、错误请求、挂死或资源泄漏。
- **未 commit / tag 公允处理**：项目红线规定 AI 未经明确要求不得擅自 commit/push，因此「未提交」是正常待办状态；扣分只针对文档「已完成」勾选失实、基线 `kernDirty` 元数据与机器校验名不副实。
- **公平性背景**：项目自 12-25 重建到 12-31 仅约一周，单人维护 + AI 协作，迭代密度很高。巴士因子天然为 1（`git shortlog -sn` 为 `belos-street` 65 / `酱汁` 13 / `belos` 1，实质是单一维护者/AI 身份集中度极高），这是个人学习项目的既定属性而非工程失误。历史已提交 commit 信息整体符合 Conventional Commits + change-id 规范，质量良好。
- **代码评价 ≠ 个人考绩**：本评分用于定位工程短板与发布风险，不评价个人能力。

### 2.2 严重度定级（沿用 belos-street 并适配发布审查）

| 级别 | 本报告含义 | 处理时机 |
| --- | --- | --- |
| **P1（发布前必修）** | 核心正确性 / 会话数据一致性 / 取消与安全护栏失效、可稳定导致挂死或协议 400；或 1.0 Must-ship 硬承诺明确缺失却已标完成 | 打 tag 前必须修复并补回归测试 |
| **P2（重要）** | 特定条件触发的行为错误、假阴性、文档与实现明显矛盾、明确的次级验收项未满足 | 强烈建议 1.0 前修主路径；边缘体验项可排入 1.0.x |
| **P3（可选 / 改进）** | 可维护性、边角输入容错、非主路径体验与微性能优化 | 可接受保持现状，择机处理 |

### 2.3 评分标尺（10 分制，按项目定位锚定）

- **9–10 优**：主路径与关键异常路径都可靠，契约与文档一致，测试覆盖负路径。
- **7–8 良**：主路径扎实、设计清晰，短板明确、局部可补，不频繁伤及日常使用。
- **5–6 中**：主路径可用，但关键负路径/生命周期缺陷明显，靠避开特定操作维持稳定。
- **3–4 差**：核心承诺系统性失效或文档严重误导，需要专项治理。
- 各模块独立评分，**不强行计算无意义的加权总分**（各模块职责与调用频率不同，避免平均数掩盖 P1 短板）。

---

## 3. Release 1.0 完成定义逐条核验

对照 [release-1.0.md](file:///Users/belos/code/personal/kern/docs/upgrade/release-1.0.md#L7-L15) 第 1 节的 5 条标准：

| # | 发布标准 | 本次核验结论 | 关键依据 |
| --- | --- | --- | --- |
| 1 | 核心原理覆盖完整，各机制可跑通并有可读文档 | **部分达成** | 代码层面 Agent Loop、流协议、compaction、分支、TUI、扩展 hooks、Skills、MCP、Markdown 均存在并有测试；README 和 architecture 有新增段落。但 teaching HTML 仍停留在早期版本（甚至把已实现的 TUI/compaction 写成「未来实现」），且部分核心机制在异常/取消路径跑不通（见 P1） |
| 2 | 个人日常可用：本地/云端模型切换、`-p` / `--json` / TUI、`--continue`、compact/fork/branch/tree、扩展、Skills、`web_fetch`、`todo_write`、MCP、Markdown | **主路径可用，日常可靠性未达标** | 正常路径均有测试或本次实测通过；但 `--continue` 会被启动失败的空壳会话劫持（P1-8）、中断工具后磁盘会话变孤儿 toolCall（P1-3）、`todo_write` 后 prompt 不更新且 `/new` 串旧 todo（P2-6）、非 TTY `-i --json` 输出非 JSONL（P2-7）、`web_fetch` 无真实字节上限（P2-12） |
| 3 | 质量基线稳定：`bun run check` 全绿；KernBench quick 与 mock reliability 通过；真实全量基线至少一次 | **部分达成** | 本次实测 `bun run check` 378 pass / `eval:validate` 通过，离线 mock reliability 2/2 通过。基线 JSON 与 raw 结果证实确实重跑（2026-12-31 01:52–01:54 北京时间），但 `kernCommit` 仍是旧 HEAD `151e176` 且 `kernDirty: true`（[kernbench-v0-deepseek-v4.1-flash.json](file:///Users/belos/code/personal/kern/evals/baselines/kernbench-v0-deepseek-v4.1-flash.json#L3-L16)）；16/16 中 2 个为本地 mock 任务（真实模型为 14/14）；`eval:quick` 默认打真实收费 API 而非离线门禁；本次审查未重跑付费模型任务 |
| 4 | 范围收敛：not-doing 未偷跑；`ai` / `agent` 零运行时依赖、无插件注册表 | **通过（仅文案小冲突）** | `packages/ai/src` 与 `packages/agent/src` 源码零改动；未引入 RPC、权限矩阵、Git 快照、运行时模型切换、HTTP MCP 等。唯一文案冲突：`not-doing.md` 把 `--tools` 写进「重新纳入」，而 release 与代码明确 B4 暂缓 |
| 5 | 发布收尾：六包 `1.0.0`、文档同步、变更归档、提交并打 tag | **未达成（不可勾选完成）** | 六包与根版本号均 `1.0.0`、`kern -v` 输出 `kern 1.0.0`；`docs/changes/README.md` 已收录 1.0 change（原地保留符合归档约定）。但 README / upgrade / not-doing / SVG / AGENTS / teaching 大量过时且同页矛盾；Markdown 开关缺失；尚未提交和打 tag（提交需你授权后进行） |

---

## 4. 实测验证记录（本次真实执行）

所有验证均使用隔离环境（`KERN_DISABLE_ENV_FILES=1`、临时 `HOME` / `KERN_SESSION_DIR`、临时 cwd），不读取或外泄 `.env` 密钥；外部网络验证均指向 `127.0.0.1` 本地一次性 mock SSE server，**未消耗真实模型 API 额度**。

### 4.1 门禁、评测与示例

| 验证项 | 命令 / 方法 | 实测结果 |
| --- | --- | --- |
| 一键质量门禁 | `bun run check` | **exit 0**：`tsc --noEmit` 通过；`oxlint packages evals` 0 warning / 0 error；`oxfmt --check` 通过；`378 pass / 0 fail`（51 文件，1471 次 expect）；`eval:validate` 通过（16 tasks：dev=13, holdout=3, quick=6, mock=2） |
| 宿主颜色环境隔离 | `NO_COLOR=1 bun test packages evals/runner` | **378 pass / 0 fail**（测试 env 隔离有效） |
| 仅 packages 测试口径 | 计数核对 | `bun test packages` 对应 **349** 条；`bun run test` 额外包含 `evals/runner` 的 29 条才是 **378** 条 |
| 离线 mock reliability | `KERN_DISABLE_ENV_FILES=1 bun run eval -- --mock --split dev --output <临时目录>` | **2/2 passed**，输出写入 `/tmp` 并已清理 |
| 版本与包声明 | `bun run packages/cli/src/cli.ts -v` + 检查 6 个 `package.json` | 输出 `kern 1.0.0`；六个包及根包均 `1.0.0`、`private: true` |
| 依赖与类型纪律 | 源码扫描 + import 检查 | 非测试源码显式 `: any` / `<any>` / `as any` 为 **0**，`@ts-ignore` / `@ts-expect-error` 为 **0**；`cli` 直接 import `ink`/`react` 为 **0**；`tools`/`mcp` 仅 `import type` `@kern/agent` |
| 教程离线示例 | `bun run docs/teaching/examples/01-event-stream.ts`、`02-agent-loop.ts` | 两个均 exit 0，正常输出 `stop` / `agent_end` 教学轨迹（`03` 为真实模型示例，本次未跑付费调用） |
| KernBench 基线溯源 | 解析基线 JSON + 检查 gitignored 的 `evals/results/baseline-20261231-deepseek-v4.1-flash/` | 目录真实存在，runId `20261230175224-deepseek-v4.1-flash`，时间 `2026-12-30T17:52:24Z`–`17:54:28Z`；汇总 `toolCallsByName` 含 `ls:7`、`glob:2`，证明确实跑在接入新工具的 1.0 上。但 2 个 reliability 任务 `tokens.totalTokens=0`、`usageReported=false`（本地 mock） |

### 4.2 真实 PTY 冒烟（亲自复核）

方法：Python `pty.openpty()`（30 行 × 100 列）启动 `cli.ts --tui`，挂载临时扩展注册 `ask_confirm` 工具（内部 `await api.confirm(...)`），模型请求指向本地 Python SSE server：

1. 首次请求返回 `ask_confirm` toolCall → TUI 正常弹出 `Confirm title` 面板，此时服务端收到请求数 = **1**。
2. 在 Confirm 打开时发送 `\x03`（Ctrl+C），等待 0.7s → 进程仍存活，服务端请求数仍为 **1**（Ctrl+C 被吞掉，循环未取消）。
3. 随后发送 Esc → 服务端请求数变为 **2**（confirm 返回 `false` 写入 toolResult，模型收到结果后发起第二次请求）。
4. 第二次请求返回 `# DoneTitle\n\n**bold**` → 终端渲染结果中 `DoneTitle` 不带 `#`、`bold` 不带 `**`（Markdown 样式渲染生效）。
5. 空闲后发送 `/exit` → 进程退出码 = **0**。

### 4.3 独立最小复现汇总（均在临时目录/脚本完成，已清理）

| 编号 | 场景 | 实测输出（关键值） | 结论 |
| --- | --- | --- | --- |
| R1 | `agentLoop` 的 `streamFn` 同步抛错 | 150ms 后 `result()` 为 `TIMEOUT_150ms`，`unhandledRejection` 计数 = 1（`agent_start` 已发出后再无终止事件） | 流永不闭合，P1 |
| R2 | `Agent` 配置抛错的 `afterToolCall` | 第 1 次失败后 `state.messages` 角色为 `[user, assistant(toolUse), assistant(error)]`（无 toolResult），`agent_end.messages` 只有 `[assistant:error]`；第 2 次 prompt 上下文出现未配对的 assistant `toolCalls` | 配对破坏 + 失败补偿失真，P1 |
| R3 | `runAgentLoopContinue` 调用前后检查入参数组 | 调用方 `context.messages.length` 从 **1 变为 2**（原地 push 了 assistant） | 篡改调用方数组，P2 |
| R4 | Provider 收到循环引用 `arguments` | `provider.stream` 同步抛出 `JSON.stringify cannot serialize cyclic structures.`（未返回 error 流） | 违背「永不 throw」，P2 |
| R5 | 回放 `stopReason:'aborted'` 但含文本 + toolCall 的 assistant | 发给 HTTP 端点的 body 含该 assistant 的 `tool_calls`（无对应 `role:tool`），紧接新 user | Provider 层未按文档跳过中止消息，P2 |
| R6 | SSE `tool_calls`：`get_`+`weather` 分片 name + 两个缺 `index` 的并行调用 | 最终只产生 **1 个** toolCall：`name:"get_"`、`arguments:{}`、`argumentsError`（3 个调用全被并进 `index=0` 槽位） | 工具名/索引合并错误，P2 |
| R7 | JSON Schema 校验 `{"constructor":123}`（`additionalProperties:false`）与 `{}`（`required:['toString']`） | 两者均 **未抛错（no throw）**；对象 `enum:[{a:1}]` 对同值 `{a:1}` 反而抛错 | 原型链绕过 + enum 浅比较，P2 |
| R8 | `bash` `timeout:0.4` 执行 `sleep 30 & echo $! >pid; wait` | 700ms 时工具未返回、孙进程仍存活；**4.7s 后工具 Promise 仍未 settle**（孙进程持有管道） | 超时护栏失效，P1 |
| R9 | 慢工具执行中 `session.dispose()` 后重开 JSONL | 磁盘 `buildMessages()` 角色为 `[user, assistant]`，`orphanToolCalls = 1` | 持久化孤儿 toolCall，P1 |
| R10 | `branchTo` 切到 assistant(toolCall) entry | 当前 `messages` 末尾为 assistant(toolCall)，`orphanToolCalls = 1` | 切叶可制造孤儿调用，P1 |
| R11 | 运行中执行 `/exit`（随后模拟 CLI `finally` 的 `dispose`） | `controller.close()` 直接退出，Agent 仍在 streaming，磁盘残留未配对 assistant toolCall；`runInteractiveMode` 返回退出码 **0** | P1 |
| R12 | 高 usage 触发 auto-compact，50ms 后 `session.abort()` | 摘要流中止后，`normalPromptCallsAfterAbort = 1`（正式 prompt 照样发给模型） | 取消语义违背，P1 |
| R13 | `compact({ timeoutMs: 40 })` 且 `streamFn` 返回永不 resolve 的 Promise | 250ms 后仍 `STILL_PENDING`、`isCompacting=true`；调用 `abort()` 后仍 `STILL_PENDING` | 压缩互斥永久锁死，P2 |
| R14 | 成功跑 `-p FIRST_SECRET_CONTEXT` → 失败跑 `-p /skill:does_not_exist` → 跑 `--continue -p CONTINUE_NOW`（本地 mock server 记录消息） | 第 2 步 exit 1；`--continue` exit 0 但本次请求用户/上下文文本只有 `CONTINUE_NOW`，`containsFirstContext = false` | `--continue` 静默丢上下文，P1 |
| R15 | MCP `close()` 面对忽略 SIGTERM 且保持事件循环的 server | 正常 stub `close()` 仅 **1ms**；忽略 SIGTERM 的 stub 600ms 后 `STILL_PENDING` 且进程仍存活（此前未兜底脚本因此卡死超 120s，需手动 SIGKILL） | 退出可永久挂死，P1 |
| R16 | `.kern/mcp.json` 正常启动，但 `--session` 含非法 `firstKeptEntryId` 使 `AgentSession` 构造抛错（MCP stub 保持事件循环，不靠 stdin EOF 自退） | CLI exit 1，报错 `Invalid compaction firstKeptEntryId`；**250ms 后 MCP 子进程 PID 仍存活** | pre-try 异常泄漏 MCP 子进程，P1 |
| R17 | 工具 `execute` 内 `await controller.confirm()`，外部调用 `session.abort()`（CLI SIGINT handler 的同一动作） | `confirm` 仍打开，300ms 后 `waitForIdle` 状态为 `STILL_BUSY_AFTER_ABORT_300ms` | confirm 不受 session abort 控制，P1 |
| R18 | 模型每轮都请求工具时 `--max-turns 1` 三模式对比 | `-p`：exit **2**、无 thinking；非 TTY `-i`：exit **0**、stdout 混入 `▸ 思考过程\nSECRET_THINK`；非 TTY `-i --json`：exit **0**、stdout 也是带 thinking 的纯文本而非 JSONL | 模式回落与护栏退出码缺陷，P2 |
| R19 | `protect-env` 行为矩阵 | write `.env.local` 拦、`.env.example` 放、`.env.production.local` **漏放**；bash `cat foo.env` **误拦**、`cat .env.production.local` 拦、`ls -la .env` 放 | 两套正则不一致且有误伤，P2 |
| R20 | `grep` 边界 | 有 `rg` 时 `(?i)alpha` 被 JS 预检拒绝；单文件 `path` 配 `glob:'*.txt'` 仍命中 `.md`；无 `rg` 且 signal 预 abort 时目录搜索返回 `RESOLVED:(no matches)` 而非抛 abort | P2 |
| R21 | `check-spec-first.mjs`（隔离临时 git 仓，暂存 3 个 `packages/` 源码文件） | 无 change-id → exit 1；带伪造不存在的 `change/20990101-does-not-exist` → **exit 0** | 机器闸门只认字符串，P2 |

---

## 5. 各功能模块评分与总结（10 分制）

### 5.1 模块评分总表

| 模块 | 得分 | 档位 | 一句话总结 | 主要关联缺陷 |
| --- | --- | --- | --- | --- |
| `@kern/ai`（消息 / EventStream / 校验 / OpenAI 兼容 Provider / faux） | **7.2** | 良 | 流协议、usage 归一与主路径 SSE 错误编码扎实；扣分于同步段 throw、tool_calls 分片合并、回放与 schema 边界 | P2-1、P2-2、P2-3、P2-4、P3-1 |
| `@kern/agent`（Agent Loop / 工具调度 / 队列 / Agent） | **5.8** | 中 | 正常循环语义贴合 PI 且测试断言真实，但低层入口挂死、after hook 异常与失败补偿链伤协议完整性 | P1-1、P1-2、P2-3、P2-18、P3-2 |
| 会话存储与压缩纯函数（`SessionManager` / `compaction.ts`） | **7.4** | 良 | v1/v2、树链完整性、先写盘后改内存、compaction 边界校验设计严谨；扣在打开/列表阶段不验证消息可重建性 | P2-8 |
| `AgentSession`（持久化订阅 / 上下文重建 / 压缩编排） | **5.8** | 中 | 空闲压缩与快照防竞态设计好；扣在取消后续跑 prompt、压缩超时覆盖不全与孤儿 toolCall 落盘 | P1-3、P1-5、P2-5、P2-6 |
| 核心 4 工具（read / write / edit / bash） | **6.2** | 中 | read/write/edit 扎实（细项 **8.2**）；bash 超时/中断不杀进程树，直接击穿安全护栏（bash 细项 **5.5**） | P1-4 |
| CLI 入口、print/JSON 与护栏（`cli.ts` / `print-mode.ts` / `help.ts` 等） | **5.8** | 中 | 参数优先级、错误退出码、JSON 剥 partial 等主路径好；非 TTY 回落、max-turns 多模式一致性、启动顺序有实伤 | P1-8、P2-7、P2-8、P2-9、P3-3 |
| 交互控制器与模式挂载（`InteractiveController` / `adapter` / `stats`） | **6.8** | 中偏上 | 事件归约、并行工具卡片、错误浮层、usage/缓存统计清晰；扣在 `/exit` 生命周期、命令表臃肿与部分命令状态同步 | P1-3、P2-9、P3-8 |
| 扩展系统（`types` / `runner` / `loader`） | **7.2** | 良 | hooks 聚合、异常隔离、重名检查、`appendEntry` 跟随当前会话都可靠；扣在生命周期事件时序与 context 浅拷贝 | P2-9、P3-7 |
| `ctx.confirm` 全链路（A5-lite） | **5.5** | 中 | 非交互安全拒绝、TUI 四个主按键与输入禁用实测可用；但 Ctrl+C 被吞、外部 abort 挂死、面板无界高、session_start 恒 false | P1-6、P2-14、P3-9 |
| `protect-env` 示例扩展 | **6.5** | 中 | write/edit 主路径与 `.env.example` 放行正确、args 类型有防御；但 `.env.*` 覆盖不全且 bash 正则误伤 | P2-10 |
| `@kern/tools`（glob / ls / grep / web_fetch / todo_write） | **5.8** | 中 | 默认接线与工厂契约清晰；grep 多处假阴性/吞 abort、web_fetch 无字节上限、todo prompt 生命周期错误拉低实用性 | P2-6、P2-11、P2-12、P3-4 |
| Skills 与 `/skill:` | **8.2** | 良 | 最成熟的新模块之一：优先级、告警、渐进披露与双模式展开都符合定位；仅多行 YAML 与坏链接等边角问题 | P3-5、P2-6 无关（独立） |
| MCP（`@kern/mcp` 客户端/适配器 + CLI 接线） | **6.2** | 中 | NDJSON、stdout/stderr 读取、并发 id、超时/abort 本地清理、分页与配置容错好；扣在退出清理挂死/泄漏与 schema 降级缺失 | P1-7、P2-13、P3-6 |
| TUI 基础视图与交互组件（输入 / Overlay / 状态栏 / Spinner / 选择器） | **8.0** | 良 | 纯视图边界干净、横向视口与 Overlay 宽度处理经 PTY 验证可靠，动画与合帧策略合理 | 整体稳定（ConfirmPanel 单独计分） |
| TUI E2 Markdown 渲染 | **5.2** | 中 | 零依赖、已接入 assistant 文本、PTY 实测基础渲染正确、CJK/emoji 不超宽；但开关缺失、长行截断缺失、嵌套与围栏解析粗糙 | P1-9、P2-14 |
| SDK 导出与包契约（D2 + manifests） | **7.5** | 良 | 六包导出面齐、README 示例在 tsconfig paths 下可真实跑通；扣在模块解析前提未说明与少量依赖声明细节 | P3-10 |
| 测试体系与 KernBench 评测 | **7.0** | 良 | 断言真实、密钥代理与沙箱隔离出色、基线真实重跑；但负路径覆盖不足、出现 dogfood 错误契约、基线 commit 元数据失真 | P2-15（另见第 7 节） |
| 工程化、依赖健康与协作治理 | **6.0** | 中 | tsc strict 配置好、0 显式 any、lint/format 统一、本地 check 完备；无 CI、hooks 未启用、spec-first 脚本可绕过 | P2-16、P3-11 |
| 文档与 1.0 发布收尾 | **4.8** | 不及格 | architecture 正文与 README 新段落是真材实料，但「同步完成」勾选失实，多文档同页矛盾严重误导读者 | P2-17、Release 标准 5 |

### 5.2 各模块优点与扣分依据（正反对照）

#### 1. `@kern/ai` — 7.2 分

**做得好的证据**

- 包零运行时依赖、导出边界干净：[index.ts](file:///Users/belos/code/personal/kern/packages/ai/src/index.ts#L1-L7)、[package.json](file:///Users/belos/code/personal/kern/packages/ai/package.json)。
- `EventStream` 双缓冲队列 + `result()` 防二次 resolve，晚消费/先 `result()` 都可用：[event-stream.ts](file:///Users/belos/code/personal/kern/packages/ai/src/event-stream.ts#L30-L70)。
- SSE 流读取正确处理 CRLF、跨 chunk 行拆分、注释行、EOF 无尾换行；HTTP 非 2xx、坏 JSON、无 `finish_reason`、fetch abort 均编码为 `error` 事件（异步 IIFE 内 catch 完备）：[openai-compatible.ts](file:///Users/belos/code/personal/kern/packages/ai/src/providers/openai-compatible.ts#L284-L299)、[openai-compatible.ts](file:///Users/belos/code/personal/kern/packages/ai/src/providers/openai-compatible.ts#L512-L528)。
- usage 缓存语义去重（先读 usage 再处理 `choices:[]` 尾包，`input = max(0, prompt - cacheRead)`）和 `length` 截断归一清晰；`structuredClone` 隔离工具参数防篡改：[validation.ts](file:///Users/belos/code/personal/kern/packages/ai/src/validation.ts#L100-L110)。

**主要扣分**：Provider「永不 throw」同步段失守（P2-1）、`tool_calls` 合并 bug（P2-2）、`error/aborted` 回放与文档不符（P2-3）、JSON Schema 子集原型键与 enum 缺陷（P2-4）。这些问题都很局部、修复成本低，修完后此模块可上 8.5+。

#### 2. `@kern/agent` — 5.8 分

**做得好的证据**

- 主循环 `transformContext → convertToLlm → 快照 Context → streamFn` 顺序与 PI 对齐：[agent-loop.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent-loop.ts#L216-L230)。
- 工具「预检串行、执行并发、`tool_execution_end` 按完成序、`toolResult` 按源序」实现清晰，`length` 截断整批拒绝、`terminate` 全票通过才停、update 队列在 `end` 前 flush：[tool-execution.ts](file:///Users/belos/code/personal/kern/packages/agent/src/tool-execution.ts#L124-L194)、[tool-execution.ts](file:///Users/belos/code/personal/kern/packages/agent/src/tool-execution.ts#L219-L250)。
- `beforeToolCall`、参数校验、工具 `execute` 抛错均转成 `isError` 的 `toolResult`，不中断循环；`Agent` 同步占锁防并发 `prompt`、运行中禁 `reset`、`waitForIdle` 等 `agent_end` 监听器完成：[tool-execution.ts](file:///Users/belos/code/personal/kern/packages/agent/src/tool-execution.ts#L252-L327)、[agent.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent.ts#L216-L239)、[agent.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent.ts#L331-L353)。

**主要扣分**：循环与工具调度主路径值 8 分，但**公开入口与异常补偿属于内核契约核心**：`agentLoop` reject 挂死（P1-1）和 `afterToolCall` 异常破坏 toolResult 配对（P1-2）直接制造不可恢复的会话状态，因此综合压到 5.8。`@kern/agent` 源码 1.0 未改，属于历史核心债在 1.0 SDK 开放后暴露出来。

#### 3. 会话存储与压缩纯函数（`SessionManager` / `compaction.ts`） — 7.4 分

**做得好的证据**

- `appendMessage` / `appendCustom` / `appendCompaction` 先 `appendFileSync` 成功再 `applyEntry` 改内存 `leafId`，写盘失败不污染内存：[session-manager.ts](file:///Users/belos/code/personal/kern/packages/cli/src/session-manager.ts#L555-L562)。
- 树完整性校验（重复 id、缺失 parent、环、断链显式报错）扎实：`getBranch` 用 `visited` 检测环：[session-manager.ts](file:///Users/belos/code/personal/kern/packages/cli/src/session-manager.ts#L391-L415)。
- 本次专项验证了「失败/中止 assistant 不落盘后的 `parentId` 连续性」：**结论无断链**。内部持久化订阅最先注册且同步执行，失败 assistant 跳过后 `leafId` 仍停在最后一条落盘 entry，后续 `appendCustom` 和下一条 user 的 `parentId` 正确指向它。
- `findKeptStartIndex` 对 `firstKeptEntryId` 做了**超出预期的细致校验**：位置在 compaction 之前、不跨上次 compaction、是 user/assistant、**且若 assistant 带 toolCall 则要求对应 toolResult 也在保留区间内**： [session-manager.ts](file:///Users/belos/code/personal/kern/packages/cli/src/session-manager.ts#L596-L648)。这一点明显好于普通学习项目。
- v1 文件追加 v2 entry 前自动升级首行 header，损坏文件在 `list` 时可回调跳过。

**主要扣分**：`open` 只逐行 `applyEntry`（[session-manager.ts](file:///Users/belos/code/personal/kern/packages/cli/src/session-manager.ts#L312-L327)），不预演 `buildMessages()`，导致 compaction 引用不合法的会话在 `--continue` 选中后才在构造阶段炸开（P2-8）。

#### 4. `AgentSession` — 5.8 分

**做得好的证据**

- `convertToLlm` 先经 `filterReplayableMessages` 过滤 `error`/`aborted`/空助手消息再交给自定义转换，不依赖单个 Provider 兜底：[agent-session.ts](file:///Users/belos/code/personal/kern/packages/cli/src/agent-session.ts#L143-L147)。
- 手动 `compact()` 有互斥锁、入口快照 `manager` / `leafId`、摘要后二次确认 session/leaf/streaming 未变才 `appendCompaction`、失败/中止零落盘副作用、摘要请求显式 `reasoningEffort: 'off'` 且不落盘不污染统计：[agent-session.ts](file:///Users/belos/code/personal/kern/packages/cli/src/agent-session.ts#L197-L288)。
- 自动压缩在固定开销本身超阈值时跳过（防每轮无效重压缩），设计思考到位：[agent-session.ts](file:///Users/belos/code/personal/kern/packages/cli/src/agent-session.ts#L354-L374)。

**主要扣分**：auto-compact abort 后继续 prompt（P1-5）、`streamFn` Promise 阶段无超时（P2-5）、`dispose` / `branchTo` 产生孤儿 toolCall（P1-3）、SDK 直接构造不注入 todo（P2-6）。

#### 5. 核心 4 工具（read / write / edit / bash） — 6.2 分

- **read / write / edit（8.2 分）**：`read` 行号、行数/行长截断与空文件提示清楚；`edit` 唯一性校验与 `replaceAll` 语义明确，用函数/`split-join` 规避 `$&` 等替换陷阱；失败统一 throw 交给 loop 转 `isError`，契约一致。
- **bash（5.5 分）**：参数校验、`cwd` 预检友好报错、非零退出/超时/中止标 `isError` 是好的；但超时与 abort 都只调 `proc.kill()` 杀外层 `bash`（[bash.ts](file:///Users/belos/code/personal/kern/packages/cli/src/tools/bash.ts#L62-L90)），既不建进程组也不杀孙进程，且 `new Response(proc.stdout).text()` 等管道 EOF——只要孙进程继承了 stdout 管道，外层 shell 死了工具也回不来。D11 把 bash/SIGINT 护栏定位为自举安全底座，这一短板必须按 P1 修。

#### 6. CLI 入口、print/JSON 与护栏 — 5.8 分

**优点**：`--json` / `--mode` 优先级防 `-p` 覆盖、`-c` 与 `--session` 互斥 exit 1、`--session` 沿用 header.cwd、`--local` 不读云端 key、`--no-api-key` 传空串阻断 Provider env 兜底、OpenCode 会话头随 sessionId 刷新、print 模式 stdout 保持纯文本且错误走 stderr、JSON 模式剥离累计 `partial` 快照（[print-mode.ts](file:///Users/belos/code/personal/kern/packages/cli/src/print-mode.ts#L28-L37)）、`--max-turns` 在纯 print 模式下「前 N 轮工具执行、第 N+1 次工具请求拦截并 exit 2」逻辑正确。

**扣分**：`main()` 单函数从 [cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L314) 延伸到第 700 行（约 386 行），把建会话、技能展开、扩展、MCP、工具冲突、prompt 拼装、信号处理、模式分发全串在一个顺序块里，`try/finally` 只包了最后一段——直接造成 P1-8（先建空文件再校验）和 P1-7 的 pre-try MCP 泄漏（`try` 在 662 行，MCP 启动在 518 行）。非 TTY `-i` 回落与 TUI 的 max-turns 状态管理也存在多处不一致（P2-7）。

#### 7. 交互控制器与模式挂载 — 6.8 分

**优点**：`InteractiveController` 不依赖 React 可纯 TS 单测（架构意识好）；事件归约器 `adapter` 按 `(assistantSeq, contentIndex)` 管理块，并行工具乱序结束原地更新；思考三态折叠、错误 overlay 清理空占位但保留已有块、30ms 合帧更新（[interactive-mode.ts](file:///Users/belos/code/personal/kern/packages/cli/src/modes/interactive-mode.ts#L104-L110)）都有真实测试与 PTY 打磨痕迹。

**扣分**：`/exit` 无运行态保护直接 `close()`（[controller.ts](file:///Users/belos/code/personal/kern/packages/cli/src/interactive/controller.ts#L247-L250)）；`runCommand` switch 约 200 行（244–450 行）；`/new` 不触发 `session_start`、不重建 todo/prompt 区段；自动压缩期间 controller 的 `compacting` 标志未置位，界面只表现为「空闲」，用户按 Esc 取消后还会撞上 P1-5 继续跑 prompt。

#### 8. 扩展系统与 `ctx.confirm` — 扩展 7.2 分 / confirm 5.5 分

**扩展系统优点**：
- `onBeforeToolCall` 与 `on('before_tool_call')` 进入同一数组按注册序首个 block 短路，没有重复执行；after 顺序叠加覆盖字段；context 按序传递数组副本、异常写 stderr 保留当前结果：[runner.ts](file:///Users/belos/code/personal/kern/packages/cli/src/extensions/runner.ts#L183-L263)。
- 六种事件类型在 `ExtensionEventMap` 类型安全定义（[types.ts](file:///Users/belos/code/personal/kern/packages/cli/src/extensions/types.ts#L60-L80)）；重名扩展工具在 runner 拒绝，四方工具在 CLI 合并时统一检查且报错前主动 close MCP（[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L565-L571)）。
- `appendEntry` 通过 `currentSessionManager()` 闭包跟随 `sessionRef.sessionManager`，`/new`、`/fork` 后自动写进新会话；同步 `appendCustom` 以当前 leaf 为父节点，本次实测并行工具写 custom entry 不分叉、不丢消息。
- 信任边界正确：`.kern/extensions` 默认不加载，需 `--trust-project-extensions`；显式 `--extension` 允许。

**扣分点**：`/new` 不发 `session_start`、`session_start` 早于 confirm 绑定与早于 systemPrompt 构造完成时机错误（详见 P2-9）；context 浅拷贝允许 handler 直接改 message 对象污染原上下文；loader 扫描遇坏符号链接在 try 外抛裸错。

**`ctx.confirm` 专项**：跨 runner/controller/TUI 三层的契约没有闭环。非交互未绑定时返回 `false` 安全不悬挂、并发第二个请求直接返回 `false`（符合 A5-lite 明确不做队列）、TUI 下 Enter/Y/Esc/N 实测正常，这些是好的；但 abort 链断裂是 P1。

#### 9. `@kern/tools` — 5.8 分

- **包契约与工具工厂**：`createGlobTool` / `createLsTool` / `createGrepTool` / `createWebFetchTool` / `createTodoWriteTool` 工厂统一，参数 JSON Schema 简洁，默认 5 项通过 `createOptionalTools` 接入 CLI（[extended.ts](file:///Users/belos/code/personal/kern/packages/cli/src/tools/extended.ts#L15-L24)），核心与可选工具合计默认 9 个。
- **子项小分**：`glob` 7.2、`ls` 7.5（排序/目录 `/` 后缀/截断正常；缺目录抛裸 ENOENT、先全量扫描再切 500 是小瑕疵）、`grep` **5.5**、`web_fetch` **6.5**、`todo_write` 工具本身 **7.2**（schema 与整表替换语义正确，扣分主要在 CLI 侧 todo prompt 生命周期 P2-6）。
- **grep 具体失分**见 P2-11：JS 正则预检误杀合法 rg 正则、单文件路径忽略 glob、fallback 1000 文件硬截断造成无提示假阴性、`catch` 吞掉 abort、二进制未过滤。这类工具模型每次会话高频调用，**假阴性比报错更危险**（模型会以为文件里没这个代码）。
- **web_fetch 具体失分**见 P2-12：承诺「响应大小上限」，实际是全量读进内存后才 slice。

#### 10. Skills 与 `/skill:` — 8.2 分

**优点**：新模块中质量最高。
- 扫描 `.kern/skills` 与 `.agents/skills`，`.kern` 同名优先去重，路径排序确定：[skills.ts](file:///Users/belos/code/personal/kern/packages/cli/src/skills.ts#L15-L53)。
- frontmatter 手写解析支持 CRLF、单双引号、值内冒号（取首个冒号）；缺 `name`/`description`/正文或未闭合 fence 会跳过并**真实输出 stderr warning**：[skills.ts](file:///Users/belos/code/personal/kern/packages/cli/src/skills.ts#L40-L46)。
- 渐进披露做对了：system prompt 只放 name/description/绝对路径清单（[skills-format.ts](file:///Users/belos/code/personal/kern/packages/cli/src/skills-format.ts#L84-L91)），不塞全文。
- `/skill:<name> [args]` 支持连字符/下划线技能名与多行参数；TUI 未知技能弹 overlay 不发请求，print 未知技能 stderr 报错 exit 1（仅留下的空会话文件问题计入 P1-8）。

**小扣分（P3）**：`description: >` / `>-` 多行 YAML 折行写法被解析成字面字符串 `">"`（外部 SKILL.md 生态常见写法，见 P3-5）；`skills.ts:28` `statSync` 在 try 外，技能目录里放坏符号链接会导致整个 CLI 启动失败；`expandSkillCommand` 空 body 返回 `matched:false` 在 print 预处理路径会被当普通文本发给模型（[skills-format.ts](file:///Users/belos/code/personal/kern/packages/cli/src/skills-format.ts#L109-L110) vs [cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L477-L487)，与 controller 的 `!expanded.matched` 报错分支不一致：[controller.ts](file:///Users/belos/code/personal/kern/packages/cli/src/interactive/controller.ts#L114-L124)）。

#### 11. MCP — 6.2 分

**优点（实测表现比预期好的部分）**

- 传输用 **NDJSON** 符合官方 MCP stdio 规范；stdout 混入非 JSON 日志行会跳过，不卡死不刷屏；stderr 持续消费，实测 2MB stderr 不造成管道缓冲区死锁：[client.ts](file:///Users/belos/code/personal/kern/packages/mcp/src/client.ts#L219-L291)。
- 请求 id 关联并发乱序响应正确（实测 300ms/20ms 并发各自返回正确结果）；超时与 `AbortSignal` 都从 `#pending` 清理并 reject，连接后续仍可用；`tools/list` 支持 `nextCursor` 分页（上限 20 页）：[client.ts](file:///Users/belos/code/personal/kern/packages/mcp/src/client.ts#L129-L198)。
- `.kern/mcp.json` 配置校验（坏 JSON、`command` 空、`args` 非字符串数组、`env` 非 string map）均只 warning 跳过，单个 server 连接失败只 warning 并 close 自身，不影响其它 server：[mcp.ts](file:///Users/belos/code/personal/kern/packages/cli/src/mcp.ts#L26-L118)。常规退出与流式中第一次 SIGINT 的 `finally` 能关闭正常 MCP client（实测 PID 退出）。

**扣分**

- 退出/异常清理可挂死或泄漏（P1-7）——**不能靠「进程收到 stdin EOF 一般会自己退」当安全网**，真实第三方 server 常带后台定时器、watch 句柄或子进程。
- `inputSchema` 不做不支持关键字诊断/降级（P2-13），违背 release C2 明文要求；MCP 工具与内置工具同名时整个 CLI 启动失败而非按来源隔离/跳过；TUI 期间 MCP stderr 直接 `process.stderr.write` 污染 Ink 渲染。

#### 12. TUI 基础视图（8.0）与 E2 Markdown（5.2）

**TUI 基础视图优点**
- 纯 props 驱动，`@kern/tui` 不 import `@kern/cli`，`mountTuiApp` 封装 Ink `render` 并传 `interactive: true` 解决 Ink 8 `CI=true` 陷阱、`exitOnCtrlC: false` 把中断语义收归控制器（[mount.ts](file:///Users/belos/code/personal/kern/packages/tui/src/mount.ts#L54-L60)）。
- `EditorInput` 单行横向视口 + 真实光标锚定、IME 友好、合并换行输入拆分提交、Overlay 按终端行列双重限制高度与滚动，这些都有既有测试和真实 PTY 踩坑记录支撑，不是纸面组件。

**Markdown 优点**
- 零新增依赖（tui 仍只有 `ink` + `react`）；`ChatView` 只对 assistant text 块启用 `MarkdownText`，user 文本保持原样（[chat-view.tsx](file:///Users/belos/code/personal/kern/packages/tui/src/components/chat-view.tsx#L22-L28)）；print 模式完全不受影响；PTY 实测标题、粗体等标记被渲染为样式，CJK/emoji 宽度由 Ink `string-width` 处理不超终端列宽。

**Markdown 扣分**（对照 [release-1.0.md](file:///Users/belos/code/personal/kern/docs/upgrade/release-1.0.md#L88)）
1. **开关完全缺失（P1-9）**：`MarkdownTextProps` 只有 `text`，`ChatView` / `App` 没有 markdown 开关，也无 CLI/env/斜杠命令入口，硬编码无条件渲染。
2. **长行截断未做（P2-14）**：所有块都是默认 `<Text>` 自动折行，200 字单行在 40 列下折成 5 行，长段落/无空格长串会撑出大量视觉行。
3. **行内嵌套/交叉解析不可靠（P2-14）**：`parseInline` 用非递归 `indexOf` 切片，`**bold with *it* inside**` 内层保留字面 `*`，``*it with `a*b` code*`` 会把斜体闭合匹配进 code span 内部。
4. **围栏判定与流式高度抖动（P2-14）**：`isFence` 只判断 `startsWith('```')`，把正文里的 ```` ```说明文字 ```` 当闭合围栏并丢弃行尾内容；空代码块首帧 `<Text>` 为空导致高度 0，后续内容到达再撑开，`body.join('\n')` 含尾换行时闭合围栏前后还会差 1 行高度。
5. **无缓存全量重解析（P3-12）**：每次渲染对 `props.text` 同步 `parseMarkdown`（[markdown-text.tsx](file:///Users/belos/code/personal/kern/packages/tui/src/components/markdown-text.tsx#L48)），且 `ChatView` 每次更新重渲所有历史 assistant 块。30ms 合帧缓解了频率，但长会话每帧仍重复解析全部历史并重建 Ink 元素树（`React.memo` + 仅当前流式块重解析即可大幅改善）。

#### 13. SDK 导出与包契约（D2） — 7.5 分

- `@kern/cli` 的 [index.ts](file:///Users/belos/code/personal/kern/packages/cli/src/index.ts#L1-L13) 导出了 `AgentSession`、`SessionManager`、system prompt、工具工厂、print mode、env、extensions runner/loader、skills、mcp、todo-store；`@kern/tools` 与 `@kern/mcp` 独立包导出主工厂与类型（[index.ts](file:///Users/belos/code/personal/kern/packages/mcp/src/index.ts)）。
- README 的 SDK 片段在 tsconfig `paths` 指向本仓库源码后，`tsc --noEmit` 0 错误，接本地 mock SSE 可独立完成一轮 prompt。
- 扣分（P3-10）：根 `node_modules` 下**没有 `@kern/*` 软链**（实测 `ls node_modules/@kern` 不存在，`bun` workspace 链接在各包自己的 `node_modules/@kern` 下），且六包全部 `private: true` 不发布 npm。因此在仓库根用 `bun -e` 或在仓库外脚本里直接 `import { AgentSession } from '@kern/cli'` 会报 `Cannot find module`。README 应补一句「仓库内脚本通过 tsconfig paths 解析；独立目录运行需配 tsconfig paths 或将包 link 到项目 node_modules」。另外 `@kern/tools` / `@kern/mcp` 把仅 `import type` 的 `@kern/agent` 放在 `dependencies`（可改 `devDependencies`，语义更准确，不阻塞）。

#### 14. 测试与 KernBench 评测 — 7.0 分；工程治理 — 6.0 分；文档收尾 — 4.8 分

这三项涉及跨模块治理，分别在**第 7 节（测试与评测专项）**和**第 6 节 P2-15 ~ P2-17**给出证据与失分明细，此处不重复展开。

---

## 6. 缺陷清单（按严重度与优先级排序）

### 6.1 P1 — 发布前必修（共 9 项）

#### P1-1 公开低层 `agentLoop` / `agentLoopContinue` 异常后事件流永不闭合，并触发 `unhandledRejection`

- **维度**：正确性 / 健壮性（内核 SDK 契约）
- **位置**：[agent-loop.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent-loop.ts#L20-L42)、[agent-loop.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent-loop.ts#L45-L72)（`void runAgentLoop(...).then(...)` 无 `.catch`；流完成判定为 `agent_end`：[agent-loop.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent-loop.ts#L123-L128)）
- **触发条件**：`streamFn` 同步抛错或 reject，或 `transformContext` / `convertToLlm` / `getApiKey` / `getSteeringMessages` / `getFollowUpMessages` 抛错，或订阅 emit 抛错。
- **实测证据**（R1）：`streamFn` 同步抛 `Error('sync boom')` 后，收到 `agent_start`，150ms 后 `stream.result()` 仍超时，同时进程触发 1 次 `unhandledRejection`（Bun/Node 默认策略可直接终止进程）。`for await` 消费同样永久挂起。
- **对比**：上层 `Agent` 类用 `runWithLifecycle` try/catch 兜住了，所以现有测试全绿；但 `packages/agent/src/index.ts` 直接 `export * from './agent-loop.ts'`，低层入口是公开 SDK 的一部分。
- **最小修复建议**：在两个包装函数的 `.then` 后补 `.catch(error => { ... })`：合成一条 `stopReason:'error'`（若 signal 已 abort 则 `'aborted'`）的 `AssistantMessage`，推送 `message_start` / `message_end` / `turn_end` / `agent_end`（或至少确保推 `agent_end` 并调用 `stream.end(newMessages)`），保证流一定闭合且绝不裸 reject。

#### P1-2 `afterToolCall` 抛错未隔离：丢失整批 `toolResult`、残留孤儿 `toolCall`、`handleRunFailure` 补偿失真并跨 run 串事件

- **维度**：正确性 / 数据一致性 / 事件协议
- **位置**：[tool-execution.ts](file:///Users/belos/code/personal/kern/packages/agent/src/tool-execution.ts#L329-L365)（`afterToolCall` 无 try/catch，对比 `beforeToolCall` 在 [tool-execution.ts](file:///Users/belos/code/personal/kern/packages/agent/src/tool-execution.ts#L272-L299) 有 try/catch）、[tool-execution.ts](file:///Users/belos/code/personal/kern/packages/agent/src/tool-execution.ts#L182-L191)（并行 `Promise.all` 一拒全拒）、[agent.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent.ts#L356-L372)（`handleRunFailure`）、[agent.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent.ts#L393-L429)
- **实测证据**（R2）：`afterToolCall` 抛错后：
  1. 已执行成功的工具没有任何 `toolResult` 消息进入 `state.messages`；`state.messages` 变成 `[user, assistant(toolUse, 含 toolCall), assistant(error, 空文本)]`。
  2. 下次 `agent.prompt('second')` 时，发给模型的消息序列为 `[user, assistant(toolCalls:1), (空 assistant 被 provider 跳过), user]`——`assistant(tool_calls)` 后面没有 `role:"tool"`，OpenAI 兼容端点直接 HTTP 400。CLI 的 `filterReplayableMessages` 只按 `stopReason` 过滤，滤不掉这条 `stopReason:'toolUse'` 的残留 assistant，**除了清空全部历史无法恢复**。
  3. `agent_end.messages` 只有 `[failureMessage]`（实测 `["assistant:error"]`），丢失本轮 user、真实 assistant 及更早轮次消息——消费 `agent_end` 的扩展 hook 拿到的上下文是假的。
  4. `message_end` 在 `processEvents` 里先 push 进 `_state.messages` 再 `await listener`；若外部监听器在 `message_end` 抛错，原 assistant 已在 `_state.messages` 中，失败处理又追加一条 `assistant(error)` 并以它发 `turn_end`，原真实消息反而没有 `turn_end`。并行慢工具未完成时失败，后续完成触发的 `emit` 会落在 `activeRun` 已清空之后（[agent.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent.ts#L423-L426)），或串进下一次新 `prompt` 的事件流。
- **最小修复建议**：
  - 在 `finalizeExecutedToolCall` 给 `afterToolCall` 加 try/catch：异常时**保留原工具执行结果**（或包装为 `isError` 结果并保留原始 `content` 摘要），保证每个 `toolCall` 一定产出配对 `toolResult`；并行执行任务用单任务隔离（任务内部 catch 到底）保证 `Promise.all` 不因单任务 reject 丢掉其它已完成的 `tool_execution_end`。
  - `Agent` 维护本次 run 的 `runNewMessages` 列表，`handleRunFailure` 的 `turn_end` 使用正确的在途 assistant（若有）、`agent_end.messages` 传 `runNewMessages`；若失败发生在工具批次中途，为未闭合的 toolCall 补齐 `isError` 的 toolResult 并 emit，避免孤儿 toolCall 留在 `_state.messages`。

#### P1-3 多条会话路径制造孤儿 `toolCall` 并落盘，恢复后模型请求必 400

- **维度**：数据一致性 / 持久化恢复 / 分支安全
- **位置**：
  - 持久化与过滤只按 `stopReason`，不校验配对：[agent-session.ts](file:///Users/belos/code/personal/kern/packages/cli/src/agent-session.ts#L85-L97)、[agent-session.ts](file:///Users/belos/code/personal/kern/packages/cli/src/agent-session.ts#L436-L445)
  - `dispose()` 先 `abort()` 立即 `unsubscribe()`，不等在途工具收尾落盘：[agent-session.ts](file:///Users/belos/code/personal/kern/packages/cli/src/agent-session.ts#L349-L352)
  - `branchTo` 允许切到任意 entry（包括工具结果尚未产生的 assistant）：[agent-session.ts](file:///Users/belos/code/personal/kern/packages/cli/src/agent-session.ts#L299-L307)、[controller.ts](file:///Users/belos/code/personal/kern/packages/cli/src/interactive/controller.ts#L395-L410)
  - `/exit` 运行中直接 `close()`（[controller.ts](file:///Users/belos/code/personal/kern/packages/cli/src/interactive/controller.ts#L247-L250)），`runInteractiveMode` 固定返回 `exitCode: 0`（[interactive-mode.ts](file:///Users/belos/code/personal/kern/packages/cli/src/modes/interactive-mode.ts#L117-L126)），随后 CLI `finally` 执行 `session.dispose()`（[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L674-L698)）
- **实测证据**：
  - R9：慢工具（耗时 1.5s）执行 200ms 时 `session.dispose()`，重开磁盘 JSONL 后 `buildMessages()` 为 `[user, assistant(toolCall)]`，`orphanToolCalls = 1`。
  - R10：`branchTo(assistantWithToolCallId)` 后当前上下文末尾是未配对 assistant，`orphanToolCalls = 1`。
  - R11：运行中调用 `controller.submit('/exit')` 后 `Agent` 仍在 streaming，磁盘文件已留下孤儿 assistant，而 TUI 最终给 CLI 的退出码是 **0**（用户脚本/外部包装器会误以为任务成功完成）。
- **影响**：OpenAI Chat Completions 协议要求每个 `tool_calls` 都有对应 `tool` 消息，恢复这种会话后每次 prompt 都会被上游 400 拒绝。`branchTo` 本身是 1.0 主打日常功能 `/branch` 的后端。
- **最小修复建议**：
  1. 会话层增加统一的「toolCall 配对规范化」：在 `buildMessages` 或 `AgentSession` 的 `convertToLlm` / `branchTo` 校验中，对每个含 `toolCall` 的 assistant，检查紧跟其后的连续 `toolResult` 是否覆盖全部 `toolCallId`；缺失的补上合成的 `isError` `toolResult`（文本说明「会话在此工具完成前被中断」）或丢弃该不完整 assistant。这样即使历史文件已有孤儿也能自愈。
  2. `dispose()` 先 `abort()`，若当前在途 run 需要落盘收尾则提供 `async close()` / 先 `await waitForIdle()`（带短超时）再 `unsubscribe()`；至少 TUI `/exit` 在运行中应先 `session.abort()` 并等待收尾，退出码返回 130（或直接提示「任务运行中，请先 Esc 中断再退出」）。

#### P1-4 `bash` 超时与 Ctrl+C 只杀外层 shell，孙进程残留并占住管道使工具长时间挂死

- **维度**：安全护栏 / 资源生命周期 / 正确性
- **位置**：[bash.ts](file:///Users/belos/code/personal/kern/packages/cli/src/tools/bash.ts#L62-L97)（`Bun.spawn` 未建独立进程组，超时/abort 仅 `proc.kill()`，随后 `await new Response(proc.stdout).text()` 等 EOF）、[bash.ts](file:///Users/belos/code/personal/kern/packages/cli/src/tools/bash.ts#L12-L33)（30k 截断在全量读完后）
- **实测证据**（R8）：执行 `sleep 30 & echo $! > child.pid; wait`、`timeout: 0.4` → 700ms 时工具未返回、孙进程 PID 仍存活；**4.7s 后工具 Promise 仍未 settle**（若等它自然结束需等满 30s）。子代理独立复现 CLI 场景第一次 SIGINT 在命令带后台进程时延迟约 3.9s 才退出，且退出后孙进程仍存活。
- **影响**：D11 与 README 承诺「第一次 Ctrl+C 终止当前模型流与子进程」在常见的 `npm run dev`、`bun test --watch`、管道命令等派生子进程的命令下失效；超长输出（如 `cat` 大日志）全量进内存有 OOM 风险。
- **最小修复建议**：macOS/Linux 下 `Bun.spawn` 使用 `detached: true` 让子进程成为新进程组组长，超时/abort 时对 `-proc.pid` 发 SIGTERM，短宽限（如 500ms）后升级 SIGKILL；读取 stdout/stderr 改为流式 reader 增量累计，超过上限（如 64KB 原始缓冲）即停止拼接并 cancel reader；清理 timer 与 abort 监听。

#### P1-5 自动压缩被 `abort()` 取消后仍继续发送用户正式 prompt

- **维度**：取消语义 / 正确性
- **位置**：[agent-session.ts](file:///Users/belos/code/personal/kern/packages/cli/src/agent-session.ts#L175-L194)（`catch` 自动压缩所有错误后无条件落到 `agent.prompt`）、[agent-session.ts](file:///Users/belos/code/personal/kern/packages/cli/src/agent-session.ts#L320-L323)（`abort()` 同时中止 `compactAbortController` 与 `agent`）
- **触发链路**：上下文超过 75% 阈值 → 用户发新消息触发 `AgentSession.prompt` → 进入 auto-compact（此时 `agent.state.isStreaming` 为 `false`）→ 用户在 TUI 按 Esc（`controller.abort` 走 `session.abort()`）或外部调 `session.abort()` → 压缩中止抛错被 `catch` 吞进 `lastCompactionError` → 此刻 agent 并未在 streaming，`agent.abort()` 是空操作 → 紧接着 `agent.prompt(input)` 正常启动模型流。
- **实测证据**（R12）：摘要流发出后 50ms 调 `session.abort()`，摘要流中止，随后正式 prompt 请求照样发出（`normalPromptCallsAfterAbort = 1`）。
- **影响**：用户明确取消后仍然产生模型调用（云端即产生费用与副作用），TUI 上表现为「按 Esc 没停，过了一会儿模型自己开始回答」。
- **最小修复建议**：在 auto-compact 的 `catch` 中区分取消原因：若错误为 abort / `controller.signal.aborted`（需让 `prompt` 感知本次取消）则**直接抛出或返回**，不再调用 `agent.prompt`；只有非取消类压缩失败才记录 `lastCompactionError` 并降级继续对话。同时在 auto-compact 开始时把 controller 的压缩状态/视图标签同步暴露给 TUI（让界面显示「正在自动压缩…（Esc 取消）」）。

#### P1-6 `ctx.confirm` 与 abort/Ctrl+C 生命周期断链：TUI Ctrl+C 被吞、外部 `session.abort()` 无法结束确认等待

- **维度**：取消语义 / 控制流挂死 / 键盘交互
- **位置**：
  - TUI 按键分支提前 return，未处理 `ctrl+c`：[app.tsx](file:///Users/belos/code/personal/kern/packages/tui/src/components/app.tsx#L13-L35)；Ink 挂载 `exitOnCtrlC: false`（raw mode 下终端不生成 OS SIGINT）：[mount.ts](file:///Users/belos/code/personal/kern/packages/tui/src/mount.ts#L57-L60)
  - `controller.abort()` 会 resolve confirm(false)，但 `cli.ts` 的 OS SIGINT 监听直接调 `session.abort()` 绕过了它：[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L649-L659) vs [controller.ts](file:///Users/belos/code/personal/kern/packages/cli/src/interactive/controller.ts#L172-L188)
  - `session.abort()` 本身不知道 `controller.confirmRequest` 的存在：[agent-session.ts](file:///Users/belos/code/personal/kern/packages/cli/src/agent-session.ts#L320-L323)、[controller.ts](file:///Users/belos/code/personal/kern/packages/cli/src/interactive/controller.ts#L204-L224)
- **实测证据**：
  - 真实 PTY（第 4.2 节）：Confirm 打开后按 Ctrl+C 0.7s，进程仍活着、服务端请求数保持 1（循环卡在工具内的 `await confirm`）；按 Esc 后请求数才变 2。
  - 直接调用复现（R17）：工具 `execute` 中 `await controller.confirm()` 时调用 `session.abort()`（即 SIGINT handler 的动作），300ms 后 confirm 面板仍在、`agent.waitForIdle()` 仍未完成。清理时只有手动 `controller.dispose()` 才让 Promise resolve。
- **最小修复建议**：`App` 的 `if (confirm)` 分支最前面优先处理 `key.ctrl && input === 'c'`（调用 `props.onAbort` 或直接 `props.onConfirm(false)` 并触发中断）；`AgentSession` 支持注册取消清理回调（或 `InteractiveController` 订阅 session abort 状态 / 在 `InteractiveController` 包一层 `session.abort`），使外部 `session.abort()` 一定触发 `resolveConfirm(false)`。这样 `await confirm` 的工具拿到 `false` 正常返回，`tool-execution` 检测到 `signal.aborted` 也能安全收尾。

#### P1-7 MCP `close()` / `connect()` 失败清理无超时与强杀兜底可永久挂死；pre-try 异常与二次 Ctrl+C 泄漏 MCP 子进程

- **维度**：资源生命周期 / 进程退出可靠性
- **位置**：
  - [client.ts](file:///Users/belos/code/personal/kern/packages/mcp/src/client.ts#L109-L127)（`close()` 发 SIGTERM 后无超时 `await proc.exited`）、[client.ts](file:///Users/belos/code/personal/kern/packages/mcp/src/client.ts#L93-L96)（`connect()` catch 里 `await this.close()`）
  - CLI 启动顺序：MCP 在 518 行启动（[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L518)），`AgentSession` 在 607 行构造（[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L607-L624)），而 `try` 块到 662 行才开始（[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L662-L699)）
  - 二次 Ctrl+C 直接 `process.exit(130)` 跳过 finally：[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L649-L653)
- **实测证据**：
  - R15：对忽略 SIGTERM 且保持事件循环的 stub，`close()` 600ms 后仍 pending、进程仍存活；前一轮复现脚本因此在 `connect()` 失败后的 `await this.close()` 永久卡死超过 120 秒（`ps` 确认父子 bun 进程均存活，最终只能 SIGKILL）。
  - R16：`.kern/mcp.json` 的 server 正常 connect 后，因 `--session` 文件含非法 `firstKeptEntryId` 使 `AgentSession` 构造在 `try` 外抛错，CLI exit 1，250ms 后 MCP 子进程 PID **仍然存活**（stub 带 `setInterval`，不会靠 stdin EOF 自行退出）。
  - 正面参照：正常遵守 SIGTERM 的 stub `close()` 只需 1ms。
- **最小修复建议**：
  1. `close()` 保持幂等但记录进行中的 `closingPromise` 让并发调用等待同一次清理；`proc.kill()`（SIGTERM）后用 `Promise.race([proc.exited, timeout(2000)])` 限时等待，超时后 `proc.kill(9)` 并再限时等待退出；必要时对 server 进程组清理。
  2. 把 `loadMcpRuntime` 之后的所有启动与执行步骤放进统一的 `try { ... } finally { closeAllMcp() }`（让变量在 try 外声明为可空句柄即可），保证 `AgentSession` 构造失败、`discoverExtensionFiles` 后续抛错等全部走到 close。
  3. 二次 Ctrl+C 强制退出前做同步清理（`close()` 的发送 SIGTERM/SIGKILL 动作拆成同步方法，或保留退出前短延时强制 kill 已登记的 MCP 子进程 PID）。

#### P1-8 `--continue` 被启动失败留下的空壳会话劫持，静默丢失上一段真实上下文

- **维度**：正确性 / 上下文连续性（用户无感知）
- **位置**：
  - 先按 cwd 选最新会话，再创建新会话文件：[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L449-L468)（`SessionManager.list` 按 mtime 降序：[session-manager.ts](file:///Users/belos/code/personal/kern/packages/cli/src/session-manager.ts#L342-L364)）
  - 创建后才做 `/skill:` 展开、扩展加载等可失败校验：[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L468-L515)（`/skill:` 报错 480 行 return 1，扩展加载失败 514 行 return 1；这些 return 都在 662 行的 `try/finally` 之前，还会留下空 session 句柄）
- **实测证据**（R14，本地 mock SSE server）：
  1. `kern -p FIRST_SECRET_CONTEXT` → exit 0，正常会话文件写入 header + user + assistant。
  2. `kern -p /skill:does_not_exist` → stderr `Unknown skill`，exit 1，但在当前目录留下一个**只有 1 行 header、从未跑过任何对话**的新 `.jsonl`，mtime 最新。
  3. `kern --continue -p CONTINUE_NOW` → exit 0，**选中第 2 步的空壳文件并在其中追加消息**，发给模型的上下文中只有 `CONTINUE_NOW`，完全没有 `FIRST_SECRET_CONTEXT`（`containsFirstContext = false`）。
- **影响**：用户只是打错一个技能名或某个扩展文件语法错误，下一次 `--continue` 就在没有任何提示的情况下「失忆」。这是日常高频 flag 的静默数据/上下文错误。
- **最小修复建议**（双保险）：
  1. 延迟创建会话文件：把 `/skill:` 展开、技能/扩展发现与加载、工具冲突检查全部挪到 `SessionManager.create` **之前**（`AgentSession` 支持外部传入已校验好的 `SessionManager`，CLI 可先用 `SessionManager.inMemory` 或在所有前置校验通过后再 `SessionManager.create`）。
  2. `SessionManager.list` / `--continue` 选择候选时跳过只有 header、没有任何 `message` entry 的空会话（并在 `open` 候选时验证 `buildMessages()` 可执行，见 P2-8）。

#### P1-9 Must-ship `E2 Markdown`「可通过简单开关关闭」完全未实现，却在 release 与 tasks 中标记 `[x]`

- **维度**：范围验收 / 声明真实性
- **位置**：
  - 承诺来源：[release-1.0.md](file:///Users/belos/code/personal/kern/docs/upgrade/release-1.0.md#L88)（「可通过简单开关关闭（如未设置时默认开启）」）；勾选位置：[release-1.0.md](file:///Users/belos/code/personal/kern/docs/upgrade/release-1.0.md#L153)、[tasks.md](file:///Users/belos/code/personal/kern/docs/changes/20261231-kern-1.0/tasks.md#L9)
  - 实现现状：[markdown-text.tsx](file:///Users/belos/code/personal/kern/packages/tui/src/components/markdown-text.tsx#L4-L6)（props 只有 `text`）、[chat-view.tsx](file:///Users/belos/code/personal/kern/packages/tui/src/components/chat-view.tsx#L22-L28)（无条件 `<MarkdownText>`）
- **证据**：全仓搜索 Markdown 开关相关的 prop / env / CLI flag / 命令均无结果。这是纯增量补丁（加一个 prop + 透传）就能补上的轻量项，漏做原因是验收时只测了「默认开启能渲染」，没有对着 release 3.4 清单逐句验收。
- **最小修复建议**：给 `MarkdownText` / `ChatView` / `App` 增加可选 `markdown?: boolean`（默认 `true`），`false` 时回退渲染原始 `<Text>{text}</Text>`；在 `cli.ts` / TUI 提供一个简单开关入口（如 `--no-markdown` 或 `KERN_MARKDOWN=0` 环境变量，比再加斜杠命令改动更小且符合「简单开关」措辞），补一条 `ChatView` 开关开/关组件测试。如果你决定 1.0 砍掉这个开关，则必须修改 `release-1.0.md` 的 Must-ship 描述，不能保留「已实现」。

---

### 6.2 P2 — 重要缺陷与验收缺口（共 18 项）

#### P2-1 Provider「永不 throw」在同步构造段失守

- **位置**：[openai-compatible.ts](file:///Users/belos/code/personal/kern/packages/ai/src/providers/openai-compatible.ts#L105-L149)（`JSON.stringify(call.arguments)` 在 132 行）、[openai-compatible.ts](file:///Users/belos/code/personal/kern/packages/ai/src/providers/openai-compatible.ts#L233-L238)（`convertMessages(context)` 在 async IIFE 外执行）、[openai-compatible.ts](file:///Users/belos/code/personal/kern/packages/ai/src/providers/openai-compatible.ts#L52-L58)、[models.ts](file:///Users/belos/code/personal/kern/packages/ai/src/models.ts#L49-L55)
- **证据**（R4）：`arguments` 含循环引用时，`provider.stream(...)` 同步抛 `JSON.stringify cannot serialize cyclic structures.`；`BigInt` 参数同理。`Models.stream` 也没有 try/catch 兜底第三方自定义 Provider 同步 throw，与 [models.ts](file:///Users/belos/code/personal/kern/packages/ai/src/models.ts#L14-L15) 和 [architecture.md](file:///Users/belos/code/personal/kern/docs/architecture.md#L59) 的「Provider 契约：永不 throw」不符。
- **建议**：把 `requestBody` 构建（含 `convertMessages` / `convertTools`）移进 async IIFE 的 `try` 内，或外层先 try/catch 捕获后 `return createErrorStream(model, message)`；`Models.stream` 对 `provider.stream` 包一层 try/catch 转 `createErrorStream`。

#### P2-2 SSE `tool_calls` 合并逻辑错误：name 不拼接分片、缺省 index 全并入 0 号槽、按到达序而非 index 排序

- **位置**：[openai-compatible.ts](file:///Users/belos/code/personal/kern/packages/ai/src/providers/openai-compatible.ts#L385-L408)、[openai-compatible.ts](file:///Users/belos/code/personal/kern/packages/ai/src/providers/openai-compatible.ts#L473-L496)
- **问题与实测**（R6）：
  1. 403 行 `state.name === ''` 才赋值 name：兼容端点若把工具名分片发送（`"get_"` + `"weather"`），结果只保留 `"get_"`。
  2. `part.index ?? 0`：同一 chunk 出现两个未带 `index` 的 `tool_calls` 时，全部被并入 index 0，参数串拼成 `{"a":1}{}`，3 个调用最终塌缩成 1 个带 `argumentsError` 的 `get_`（实测复现）。
  3. `orderedToolStates` 按 `contentIndex`（创建/到达顺序）而非上游 `index` 排序；且 `toolcall_end` 全部积压到流末尾才发，导致 `toolcall_start` 区间交叉，与 `architecture.md` 协议图 `toolcall_start → delta* → toolcall_end` 逐块闭合形式不一致（`Agent` 内部消费最终结果不受影响，但直接消费 `AssistantMessageEvent` 的外部 SDK 会受影响）。
- **建议**：维护 `nextFallbackIndex` 计数器（缺省 index 时分配新槽位而非固定 0，或跟踪当前活跃 index）；对后续非空 `function.name` 做增量拼接（兼容只发一次全量 name 的端点：若新片段以当前 name 为前缀或等于当前 name 则不重复累加，或按 OpenAI 官方语义 name 只在首个 delta 发全量、后续分片为追加——建议仅在 `part.function.name` 非空且不等于已有全量时拼接并补测试）；在确认 `tool_calls` 结束或按 index 关闭块时发出 `toolcall_end`，至少把排序键改为上游 `index`。

#### P2-3 `Agent` 默认回放与 Provider 回放不跳过 `error/aborted` 内容消息，违背 `architecture.md`

- **位置**：[agent.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent.ts#L70-L78)（`defaultConvertToLlm` 原样放行 assistant）、[agent.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent.ts#L137)（`abort` 后 aborted assistant 留在 `state.messages`：[architecture.md](file:///Users/belos/code/personal/kern/docs/architecture.md#L137) 已写明记入 state）、[openai-compatible.ts](file:///Users/belos/code/personal/kern/packages/ai/src/providers/openai-compatible.ts#L117-L137)（126 行只看文本/toolCall 是否为空，不查 `stopReason`）、[architecture.md](file:///Users/belos/code/personal/kern/docs/architecture.md#L76)（文档写「错误 / 中止…助手消息跳过」）
- **实测**（R5）：`Agent` 在模型流出 toolCall 后 abort，`state.messages` 残留 `stopReason:'aborted'` 且带 toolCall 的 assistant；直接再用 `Agent.prompt('next')`，发给上游的是 `[user, assistant(tool_calls), user]`，缺 `role:'tool'` → 400。`Agent.continue()` 在末尾是 assistant 时又会直接抛 `Cannot continue from message role: assistant`，用户无法用 `continue` 恢复。`AgentSession` 靠 `filterReplayableMessages` 把整条 `aborted` 滤掉避免了 CLI 主路径出错，但直接用 `Agent` + Provider 的 SDK 用户会踩中。
- **建议**：Provider `convertMessages` 在 126 行之前加 `if (message.stopReason === 'error' || message.stopReason === 'aborted') break`（与文档完全一致，且能保护工具循环/自定义场景）；`Agent.defaultConvertToLlm` 同步过滤 `error/aborted` assistant；并统一补上「过滤后若存在孤立 `toolResult` 也一并清理」的工具配对检查（与 P1-3 共用一个小工具函数即可）。

#### P2-4 `validation.ts` 使用 `in` 运算符检查属性，原型链可绕过 `required` / `additionalProperties:false`；`enum` 浅比较与未知 `type` 放行

- **位置**：[validation.ts](file:///Users/belos/code/personal/kern/packages/ai/src/validation.ts#L17-L37)（未知 `type` default 返回 `true`）、[validation.ts](file:///Users/belos/code/personal/kern/packages/ai/src/validation.ts#L43-L92)（46 行 `item === value`、74/81/88 行 `key in record` / `key in properties`）
- **实测**（R7）：
  - schema `{ type:'object', properties:{}, additionalProperties:false }` 对 `JSON.parse('{"constructor":123}')` **校验通过**（`'constructor' in properties` 沿原型链为 true）；同理 `__proto__`、`toString`、`valueOf` 都能绕过额外字段拦截。
  - schema `required:['toString']` 对 `{}` **误判存在**（`record['toString']` 继承自原型且非 undefined）。
  - schema `enum:[{a:1}]` 对参数 `{a:1}` 报 `expected one of`（对象引用不等，若承诺 JSON Schema `enum` 则对象枚举语义不符）。
  - `type:'strng'` 拼错或 MCP 传入未支持类型时 `matchesType` 返回 `true` 静默放行（与 P2-13 的 MCP schema 降级直接相关）。
- **建议**：所有自有属性判断改用 `Object.hasOwn(record, key)` / `Object.hasOwn(properties, key)`（或 `Object.prototype.hasOwnProperty.call`）；未知非空 `type` 返回 false 报错而非 true；`enum` 若只打算支持原始值，在文档注明并用深比较（或 `JSON.stringify` 规范比较）支持对象枚举；`properties` 字典用 `Object.create(null)` 或 `Map` 更干净。

#### P2-5 `compact({ timeoutMs })` 超时不覆盖 `await streamFn(...)` 阶段，可永久锁死压缩状态

- **位置**：[agent-session.ts](file:///Users/belos/code/personal/kern/packages/cli/src/agent-session.ts#L41-L75)（`waitForSummaryResponse` 接收已 resolve 的 `resultPromise`）、[agent-session.ts](file:///Users/belos/code/personal/kern/packages/cli/src/agent-session.ts#L245-L257)（先 `await this.streamFn(...)` 再启动 timer）
- **实测**（R13）：`streamFn` 返回 `new Promise(() => {})` 时，`compact({ timeoutMs: 40 })` 在 250ms 后仍 pending、`isCompacting === true`；调用 `session.abort()` 后依然 pending 且 `compacting` 不复位（`dispose()` 也无法复位）。后续所有 `prompt` / `compact` / `branchTo` / `forkSession` 全部抛 `Agent is currently compacting`，会话实例报废只能重建。
- **说明**：默认 OpenAI Provider 同步返回 `EventStream`，所以现有 CLI 测试不触发；但 `StreamFn` 类型允许返回 Promise，自定义 Provider/SDK 用户容易踩中。
- **建议**：把 `Promise.resolve().then(() => this.streamFn(...))` 本身也纳入带 `signal` 和 `timeoutMs` 的 `race` 包装中；超时/abort 触发时执行 `controller.abort()` 并 reject，确保 `finally` 一定清理 `this.compacting = false`。

#### P2-6 `todo_write` 的 system prompt 只在启动拼一次：运行中不更新、`/new` 与 `branchTo` 串旧会话/分支 todo

- **位置**：[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L576-L587)（启动时一次性 `formatTodoPrompt` 拼进 `extraSections`）、[agent-session.ts](file:///Users/belos/code/personal/kern/packages/cli/src/agent-session.ts#L326-L335)（`startNewSession` 调 `agent.reset()`，而 `reset` 保留 `systemPrompt`：[agent.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent.ts#L215-L227)）、[todo.ts](file:///Users/belos/code/personal/kern/packages/tools/src/todo.ts#L34-L37)（未过滤未完成项）
- **问题与实测**：
  1. 会话中模型调用 `todo_write` 只写 session `custom` entry（[todo-store.ts](file:///Users/belos/code/personal/kern/packages/cli/src/todo-store.ts#L42-L44)），下一轮请求的 system prompt **不含刚写入的 todo**（只能靠工具结果文本看到一次；之后上下文再长/再压缩，system prompt 的 todo 区段仍是旧的或不存在）。
  2. 旧会话有 todo 时执行 `/new`，`agent.reset()` 保留原 `systemPrompt`，**新会话带着旧会话的 todo 提示**（实测 `/new` 后 prompt 中仍含 `old-session-task`）；`branchTo` 切到 todo 不同的历史分支也不重算。
  3. release 与 not-doing 写的是「提示当前**未完成**项」，但 `formatTodoPrompt` 把 `completed` 的 `[x]` 项也全部列出。
  4. SDK 用户直接 `new AgentSession({ sessionManager })` 恢复含 todo 的会话时，默认 `systemPrompt` 没有 todo 区段（只有 `cli.ts` 手动拼了，SDK 导出的 `AgentSession` 本身不知道 todo）。
- **建议**：不要把 todo 固化在静态 `systemPrompt` 字符串里。在 `AgentSession` 组合一个内部 `transformContext`（或每次 `prompt` 前刷新 systemPrompt 中的固定标记区段）：从 `sessionManager`（按当前 `leafId` active branch）实时 `readTodosFromSession`，只格式化非 `completed` 项（或标注「当前未完成 todo」）注入上下文末尾 user/system 提示，`/new` 后因为读的是新 `sessionManager` 自然为空，`branchTo` 后自动跟随当前分支。若同时接入扩展 `transformContext`，注意与 runner 的组合顺序。

#### P2-7 非 TTY `-i` 回落破坏 `--json` / `--thinking` 参数契约；`--max-turns` 退出码与计数在交互路径失效

- **位置**：[interactive-mode.ts](file:///Users/belos/code/personal/kern/packages/cli/src/modes/interactive-mode.ts#L57-L65)（硬编码 `mode:'text', thinking:true, showTools:true`）、[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L663-L690)（`wantsInteractive` 分支 674 行直接 return，绕过了 684 行的 `maxTurnsStopped` exit 2 判定）、[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L533-L535) 与 [cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L627-L629)（`turnCount` 只在 `turn_start` 累加，从不因新用户 prompt 清零）
- **实测**（R18，模型每轮都请求工具）：
  - `-p loop --max-turns 1`：exit **2**，stdout 无 thinking，stderr 有护栏说明。
  - 非 TTY `-i loop --max-turns 1`：exit **0**（没查 `maxTurnsStopped`，只返回 `runPrintMode` 的 `result.exitCode`；被 block 工具标失败但未报错所以是 0），且未传 `--thinking` 也把 `SECRET_THINK` 输出到了 stdout。
  - 非 TTY `-i loop --json --max-turns 1`：stdout **不是 JSONL**，而是 `▸ 思考过程\nSECRET_THINK...` 纯文本，stderr 混入工具摘要——管道消费者按 JSON 解析直接报错。
  - TUI 真 TTY 下：`turnCount` 跨多次用户提问累计，`--max-turns 2` 会变成「整个 TUI 进程一辈子最多跑 2 轮工具」，后续提问一调工具就被拦截；且 TUI 退出时 `maxTurnsStopped` 也不影响退出码/提示（`controller` 仅把 block 当普通失败工具显示）。
- **附带小矛盾**：裸 `-p`（不带 prompt）在 TTY 下进入 TUI（[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L108-L111) 不设显式 print 标记，[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L354-L355) `!args.prompt` 判 true），与 [README.md](file:///Users/belos/code/personal/kern/README.md#L168)「显式指定 `-p` 时…不被无 prompt 默认 TUI 影响」不符。
- **建议**：非 TTY 回落改为把 `args.mode`、`args.thinking`、`args.showTools` 透传给 `runInteractiveMode` / `runPrintMode`，fallback 完成后执行与 print 分支完全一致的 `maxTurnsStopped` → exit 2 判定；`turnCount` 在每次新用户 prompt（非 steer/工具续轮）开始时重置为 0（TUI 中通过监听新一轮首次 user `message_start` 且非 steer 来归零，或在 `controller.submit` 新任务时调 `session` 层计数钩子），护栏触发时给 TUI overlay/状态提示。`-p` 记录 `printExplicit` 避免裸 `-p` 掉进默认 TUI。

#### P2-8 `SessionManager.open` / `--continue` 不预验证 `buildMessages()`，损坏 compaction 引用在选中后才崩

- **位置**：[session-manager.ts](file:///Users/belos/code/personal/kern/packages/cli/src/session-manager.ts#L312-L327)（`open` 只 `applyEntry`）、[session-manager.ts](file:///Users/belos/code/personal/kern/packages/cli/src/session-manager.ts#L212-L228)（`parseEntry` 对 `compaction` 只查 `firstKeptEntryId` 是 string/null）、[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L455-L463)（`--continue` 循环只 `SessionManager.open` 成功就 `break`）
- **证据**（与 R16 同源）：构造含 `firstKeptEntryId: 'missing-entry'` 的合法 JSON 行时，`open` 成功；直到 `new AgentSession` 内 `sessionManager.buildMessages()` 才抛 `Invalid compaction firstKeptEntryId: ... is not on the active branch`。
- **影响**：`--continue` 宣称「损坏文件跳过并 stderr 告警」，但这类「结构合法、语义不可重建」的文件不会被跳过，而是让整个命令 exit 1；若排在它后面还有更早的正常会话也不会尝试；在交互模式下它还会导致 P1-7 的 MCP 泄漏。
- **建议**：`--continue` 候选验证与 `SessionManager.open`（或单独加 `validateBranch(leafId)`）在确定选中前调用一次 `buildMessages()` 试算，抛错就按损坏文件走 `onInvalid` 告警并 `continue` 检查下一个候选。成本极低（只影响恢复启动路径，且 buildMessages 复杂度为 O(n)）。

#### P2-9 扩展生命周期时序三处错位：`/new` 不发 `session_start`、`session_start` 内 `confirm` 恒 false、`session_start` 内 `appendSystemPrompt` 无效

- **位置**：
  - `emitSessionStart` 全仓只在启动调一次：[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L644-L646)；`/new` 只调 `startNewSession()`：[controller.ts](file:///Users/belos/code/personal/kern/packages/cli/src/interactive/controller.ts#L254-L281)
  - `emitSessionStart` 在 645 行执行，而 confirm handler 直到 `runInteractiveMode` 内 `onControllerReady`（[interactive-mode.ts](file:///Users/belos/code/personal/kern/packages/cli/src/modes/interactive-mode.ts#L100)，对应 [cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L669-L672)）才绑定；`runner.confirm` 未绑定直接返回 `false`（[runner.ts](file:///Users/belos/code/personal/kern/packages/cli/src/extensions/runner.ts#L138-L140)）
  - `systemPrompt` 在 582 行已构造完毕（收集 `getAppendedSystemPrompt()` 快照），`emitSessionStart` 在其后的 645 行才触发：`session_start` handler 里调用 `api.appendSystemPrompt(...)` 会被 push 进 `#appendedSystemPrompts` 数组，但**永远进不了当前 systemPrompt**，`/new` 也不重算，全程静默无效。
- **影响**：扩展作者最自然的写法就是「在 `session_start` 钩子里注入本次会话的 prompt / 请求用户确认初始化 / 初始化会话状态」。当前三个配套 API（`session_start`、`confirm`、`appendSystemPrompt`）组合起来全部踩空或半残，而 `design.md` 写了「订阅 session 事件转发给 runner」，使用者会以为按会话触发。
- **建议**（单点改动即可理顺时序）：
  1. 在交互模式挂载并绑定好 `confirmHandler` 之后、执行 initialPrompt 之前发首次 `session_start`（把启动期的首次 `emitSessionStart` 移到交互 controller ready 后；print 模式仍在 session 构造完成后、prompt 前发）。
  2. `/new` 成功后（`sessionRef` 已指向新 manager）补发 `emitSessionStart({ sessionId: session.sessionManager.header.id })`。
  3. system prompt 中的扩展追加区段改为**每次请求前动态组装**（在 `transformContext` 外层包装或 `AgentSession` 每次 `prompt` 前重算 `extraSections` 中「扩展段」部分），或者明确规定 `appendSystemPrompt` 仅允许 factory 阶段调用并在之后调用时输出 warning。推荐前者，配合 P2-6 的 todo 动态区段一起做成可刷新的 prompt sections。

#### P2-10 `protect-env` 对 `.env.*` 保护不完整且两套正则互相矛盾、bash 正则误伤普通文件

- **位置**：[protect-env.ts](file:///Users/belos/code/personal/kern/examples/extensions/protect-env.ts#L9)（`ENV_NAME` 只允许 `.env` 或 `.env.<一层后缀>`）、[protect-env.ts](file:///Users/belos/code/personal/kern/examples/extensions/protect-env.ts#L30-L40)（bash 正则 `\.env` 前无边界、硬 `block:true`）
- **实测**（R19）：
  - `write` `.env.local` → 拦截（正确）；`.env.example` → 放行（正确）；`.envrc` → 放行（正确）。
  - `write` `.env.production.local` / `.env.development.local` → **放行**（正则只允许一层后缀），违背 release A6a 与 README 写的保护 `.env.*`。
  - `bash` `cat .env.production.local` → 拦截（因为 bash 正则行为不同，两个入口规则不一致）。
  - `bash` `cat foo.env` → **误拦截**（`\.env` 前没有路径/词边界，`foo.env` 含子串 `.env`）。
  - `bash` 命中后是 `block: true` 硬拒绝（reason 里写「仅为提示性规则」），而 [architecture.md](file:///Users/belos/code/personal/kern/docs/architecture.md#L243) 写「bash 仅保守提示」（听起来像只提示不拦截），README 又写「拦截常见 bash 读取」（与代码一致）——三处措辞需要统一成「启发式硬拦截（非安全边界）」或真的只做提示，二选一写清。
- **建议**：write/edit 的正则改为 `^\.env(?:\..+)?$` 且明确排除 `.env.example`（如 `/^\.env(?:\.(?!example(?:\..*)?$).+)?$/` 或直接先判 `.env.example` 精确放行再判 `name === '.env' || name.startsWith('.env.')`——**字符串判断比正则更直白不易错**：`name === '.env' || (name.startsWith('.env.') && name !== '.env.example')`）。bash 用 `(?:^|[\s'"=/])\.env(?![\w-])` 类带边界表达式（或提取命令里的 token 做 basename 判断），并让 bash 与 write/edit 共用同一个 `isProtectedEnvPath` basename 判断逻辑。

#### P2-11 `grep` 工具五处实测缺陷：假阴性、误杀 rg 正则、吞掉 abort、二进制污染

- **位置**：[grep.ts](file:///Users/belos/code/personal/kern/packages/tools/src/grep.ts#L90-L146)（fallback 实现）、[grep.ts](file:///Users/belos/code/personal/kern/packages/tools/src/grep.ts#L166-L186)（预检与 rg/fallback 分流）、[grep.ts](file:///Users/belos/code/personal/kern/packages/tools/src/grep.ts#L162)（`glob` 参数描述误写「for fallback mode」，实际 rg 分支 50 行也用了 `--glob`）
- **实测**（R20）：
  1. **误杀 rg 正则**：机器装了 `rg` 也先用 JS `new RegExp(params.pattern)` 预检（169 行）。合法 rg/Rust regex 内联标志 `(?i)alpha` 被直接拒为 `Invalid regular expression ... unrecognized character after (?`；反过来 JS 专有语法如 `alpha(?=\s)` 过了预检却导致 `rg` exit 2 报错。
  2. **单文件 path 行为不一致**：181 行只要 `statSync(base).isFile()` 就强制走 `fallbackSearch` 而不走 `rg`；且 fallback 对单文件分支（115–116 行）不做 `glob` 匹配——实测 `path:'sub/nested.md', glob:'*.txt'` 仍返回 `sub/nested.md:1:alpha` 命中（`glob` 被静默忽略）。
  3. **fallback glob 漏子目录**：`glob.match(relative(base, fullPath))` 对模式 `*.md` 在嵌套目录下不匹配 `sub/nested.md`（而 rg 的 `--glob '*.md'` 会匹配任意深度 basename），有 rg 和无 rg 结果不一致。
  4. **1000 文件硬截断导致假阴性**：111 行 `candidates.length >= MAX_MATCHES * 5`（1000 个候选文件）即停止遍历，**即使第 1200 个文件才有匹配也返回 `(no matches)` 且 `truncated: false`**。用户/模型完全不知道后面还有文件没搜。
  5. **`catch` 吞掉 abort 与 I/O 错误**：120 行 `catch {}` 包住 `visitDir`，而 `visitDir` 在 signal abort 时抛 `Operation aborted`（100 行）——结果被当成「目录不可读」静默吞掉。实测预 abort signal 搜索目录返回 **`RESOLVED:(no matches)`**（已中止却报告「没搜到」）。这同时命中 belos-street 的「捕获异常后静默吞掉且无日志」红线场景。
  6. **二进制注释与实现不符**：142 行注释写「跳过二进制或不可读文件」，但 131 行直接 `readFileSync(file, 'utf8')` 后按行正则匹配，没有 NUL/二进制检测；含匹配文本的二进制文件会把 `\u0000` 等控制字符直接喂给模型上下文。
- **建议**：rg 可用时不做 JS `RegExp` 预检（直接交 rg，exit code 非 0/1 时已有 stderr 报错）；单文件也走统一匹配逻辑并应用 `glob`（或明确 glob 只对目录生效并在 schema 描述写清，建议统一应用）；fallback 去掉 1000 候选硬上限（只保留 `MAX_MATCHES` 匹配数与 `MAX_OUTPUT_CHARS` 输出上限，边遍历边匹配边提前终止），`catch` 里先判断 `signal?.aborted` 就重抛 abort、其余 I/O 错误才跳过；读文件前 slice 头部检查 `\0` 跳过二进制；`glob` 参数描述去掉「for fallback mode」。

#### P2-12 `web_fetch` 响应大小上限是「全量读进内存后再截断」，未限制真实下载量，非文本类型直接回灌

- **位置**：[web-fetch.ts](file:///Users/belos/code/personal/kern/packages/tools/src/web-fetch.ts#L48-L55)（`const raw = await response.text()` 后才 `converted.slice(0, MAX_CHARS)`）
- **问题**：release 3.2 与 `design.md` 承诺「响应大小上限」，但实现只限制了**返回给模型的字符数**，没有限制**网络读取量与内存占用**。子代理实测本地 server 发送 20MB 响应，工具全部读进内存后才截成 3 万字符（个人电脑遇到几十/几百 MB 的异常端点会白等带宽并吃内存；15s 超时内高速内网/本地下载量无上限）。此外 `application/octet-stream` 等非文本类型直接 `raw.trim()` 原样返回（含 NUL 字符）。HTML→文本转换在截断前对整篇 20MB HTML 跑多轮正则替换，CPU 与内存放大更明显。
- **建议**：用 `response.body.getReader()` 循环读取并按累计字节数（如 512KB 原始字节上限，足够提取 3 万字符正文）截断后 `reader.cancel()`；非 `text/*`、`application/json`、`application/xml` 等文本 content-type 显式抛可读错误（拒绝向模型回灌二进制）。SSRF 防护按 `not-doing.md` 定位保持不做，不冲突。

#### P2-13 MCP 工具适配与共存三处验收/设计缺口：schema 不支持字段无诊断降级、跨来源重名直接卡死启动、stderr 污染 TUI

- **位置**：
  - schema 原样透传：[adapter.ts](file:///Users/belos/code/personal/kern/packages/mcp/src/adapter.ts#L5-L15)；对照承诺 [release-1.0.md](file:///Users/belos/code/personal/kern/docs/upgrade/release-1.0.md#L78)（「`inputSchema` 作为 `parameters`（遵守现有 JSON Schema 子集，不支持字段给出诊断/降级）」）
  - MCP 工具与内置/可选/扩展同名时 CLI 整体退出 1：[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L566-L571)；对比 MCP 内部重名只是 warning 跳过：[mcp.ts](file:///Users/belos/code/personal/kern/packages/cli/src/mcp.ts#L102-L106)
  - stderr 无条件写 `process.stderr`：[mcp.ts](file:///Users/belos/code/personal/kern/packages/cli/src/mcp.ts#L95-L97)；`/tools` 面板只显示 `name` 与原始 `description` 首行：[controller.ts](file:///Users/belos/code/personal/kern/packages/cli/src/interactive/controller.ts#L416-L424)（MCP `label` 里的 `MCP:` 前缀没显示，description 存在时看不到 server 来源，对照 release C3「`/tools` 或启动信息可看到来源」）
- **证据与影响**：
  1. 实测带 `anyOf:[{type:'string'},{type:'number'}]` 的 MCP schema 原样保留在 `parameters`；而 Kern 的 `validateToolArguments` 不认识 `anyOf`，对 `{x:true}` 这类违反 `anyOf` 的参数**直接放行**。若上游 OpenAI 兼容端点不支持 `$ref`/`oneOf`/`anyOf` 还会在请求时报 400，且没有任何 warning 告诉用户是哪个 MCP 工具 schema 不兼容。这是 release 明文要求被漏做的项。
  2. 第三方 MCP server 很容易出现 `read`、`grep`、`ls`、`bash` 这类通用名。一旦撞上 Kern 默认 9 工具，整个 Kern 退出 1 连 TUI/print 都进不去，哪怕配置里还有其它完全没冲突的 MCP server。内部重名跳过、外部重名团灭，策略不一致。
- **建议**：
  - 在 `mcpToolToAgentTool`（或 `loadMcpRuntime` 连接后）对 `inputSchema` 递归扫描关键字，只保留/降级为 Kern 支持的子集（不支持的关键字如 `anyOf`/`oneOf`/`allOf`/`$ref` 若出现在顶层 properties 类型位置则降级该属性为 `{}` 即不限制具体 type，同时 `warnings.push` 输出「MCP 工具 X 含不支持 schema 字段 anyOf，已降级宽松校验」），保证不会静默放行错误类型且可诊断。
  - MCP 工具与内置/扩展冲突时改为 `warnings.push` 跳过该冲突 MCP 工具（与 MCP 内部冲突策略一致），或者给 MCP 工具默认加 `<server>__<tool>` 命名空间（改动面稍大但长期更干净；个人最小版用「冲突跳过 + warning」最稳）。
  - `mcp.ts` 的 `onStderr` 允许由 `cli.ts` 注入模式感知回调：TUI 模式把最近 N 行（如 50 行）存内存环形缓冲不直写 stderr（可在 `/tools` 或扩展状态里查看摘要），print/JSON 模式再写 stderr（JSON 模式 stderr 可保留，stdout 干净）。`/tools` 显示行补上来源（把 `label` 或 `server` 信息包含进去，或在 `AgentTool.description` 首行注明 `[MCP:server]`）。

#### P2-14 Markdown 长行截断、嵌套/围栏解析与 `ConfirmPanel` 高度边界问题

- **位置**：[markdown.ts](file:///Users/belos/code/personal/kern/packages/tui/src/state/markdown.ts#L57-L94)（`parseInline`）、[markdown.ts](file:///Users/belos/code/personal/kern/packages/tui/src/state/markdown.ts#L105-L112) 与 [markdown.ts](file:///Users/belos/code/personal/kern/packages/tui/src/state/markdown.ts#L167-L182)（围栏）、[markdown-text.tsx](file:///Users/belos/code/personal/kern/packages/tui/src/components/markdown-text.tsx#L20-L53)、[confirm-panel.tsx](file:///Users/belos/code/personal/kern/packages/tui/src/components/confirm-panel.tsx#L8-L21)
- **问题与证据**：
  1. **长行只折不截断**：`release-1.0` 3.4 要求「长行截断保持终端宽度」。当前未截断（例如 `truncateOverlayLine` 逻辑可复用），200 字符行在 40 列下折 5 行；不超出屏幕列宽（Ink 兜底），但超出承诺的单行视觉行数。
  2. **嵌套/交叉标记解析错**（R/实测 E）：`**bold with *it* inside**` → `[{ text:'bold with *it* inside', bold:true }]`；`*it with \`a*b\` code*` → `[{ text:'it with \`a', italic:true }, { text:'b\` code*' }]`（斜体闭合星号匹配到了反引号 code span 里面的 `*`）；`***both***` 被切成粗体 `*both` 加尾部字面 `*`。未闭合外层标记（如 `**unclosed and *it*`）内层斜体仍会单独生效，流式输出中途未闭合标记闭合前样式抖动较大。
  3. **围栏行判定过宽与高度跳动**：`isFence` 用 `line.trimStart().startsWith('```')`，正文中的 ```` ```说明文字 ```` 在代码块内会被当成闭合行并**丢弃该行后面的文字**；```` ````js ```` 四反引号会被把 `` `js `` 当语言名。空代码块（如流式刚输出 ```` ```ts\n ````）`block.text === ''` 渲染空 `<Text>` 高度塌陷为 0，首个代码字符到达再撑出高度，闭合前后尾换行又导致行数跳变。
  4. **`ConfirmPanel` 无高度上限**：`detail.split('\n')` 原样逐行 `<Text>` 渲染，没有复用 `OverlayPanel` 的限高/截断/滚动。子代理实测 40 行 detail + 100 字符标题在 40 列下渲染出 **127 行**，会把输入框和双行状态栏直接挤出可视区域，确认弹窗标题也可能被顶出屏幕。
- **建议**：
  - 确认浮层直接复用 `OverlayPanel` 的行宽截断与最大行数约束（或限制 detail 最多显示 6–8 行 + 标题截断），保证任何 detail 长度下键盘提示行与底部输入/状态区都可见。
  - Markdown 行内解析改为**先扫 code span（`` `...` `` 内不参与任何 `*` 匹配），再在非 code 段内按 token 状态机处理 `**` 和 `*`**，并明确文档声明「不支持粗斜体嵌套」或实现栈式两层嵌套（代码量不大）。围栏闭合要求正则 `^```\s*$`（只允许空白），打开行提取语言标识；空代码块先渲染一个占位空行避免首帧塌陷，去掉 `body` 末尾多余空行。
  - 长行处理上建议与 release 对齐：普通段落允许自然折行（更适合阅读），对**超长无空格 token / 单行代码块**按宽度截断加 `…`；或者若你更喜欢折行，修改 release 文案为「长行折行且不超过终端列宽」——二选一保持一致即可。

#### P2-15 测试与评测门禁口径：负路径盲区大、dogfood 测试契约本身写错、基线 commit 元数据失真与计数口径不一

- **位置与证据**：
  - **测试契约错例（dogfood 反例）**：[html-to-text.test.ts](file:///Users/belos/code/personal/kern/packages/tools/src/html-to-text.test.ts#L22-L26) 断言 `'<p>... B &nbsp;end</p>'` 输出 `'B\nend'`，于是 [html-to-text.ts](file:///Users/belos/code/personal/kern/packages/tools/src/html-to-text.ts#L41-L47) 把 `nbsp` 映射成 `'\n'`（HTML 中 `&nbsp;` 是不间断**空格**，应为 `' '`，实测 `<p>a&nbsp;&nbsp;b</p>` 输出 `'a\nb'`）。而 [tasks.md](file:///Users/belos/code/personal/kern/docs/changes/20261231-kern-1.0/tasks.md#L15) 把「实现符合测试契约，未改测试」当作验收通过的正面记录——**恰好证明「本地模型不改测试 + 测试全绿」只能保证实现符合测试，不能保证测试本身符合领域语义**。`nbsp` 是网页里极高频实体，每个含 `&nbsp;` 的普通词间空格都会被换成换行。
  - **负路径测试缺口**：新增测试集中在正常调用与简单报错（`stopReason:'error'` 的 faux 脚本响应），缺：`afterToolCall` reject、`streamFn` Promise reject 对低层 `agentLoop` 的影响、`dispose`/`/exit`/`branchTo` 中途中断工具的磁盘恢复配对、auto-compact abort 后续行为、MCP 忽略 SIGTERM 或 pre-try 失败清理、Confirm 打开时的 Ctrl+C 与外部 `session.abort()`、`--continue` 遇到空壳会话。因此 378 全绿与 9 个 P1 并存。
  - **基线元数据与统计口径**：[kernbench-v0-deepseek-v4.1-flash.json](file:///Users/belos/code/personal/kern/evals/baselines/kernbench-v0-deepseek-v4.1-flash.json#L3-L16) 中 `kernCommit` 为 `151e176675b...`（1.0 改动前的 HEAD），`kernDirty: true`。tag `v1.0.0` 后这个基线依然指向旧 commit。同时 `taskCount=16, passedTrials=16` 中有 2 个是 `"provider": "mock"` 的离线任务（`reliability-max-turns`、`reliability-provider-error` 的 `task.json` 已核实，二者 token 全 0），所以对外表述「16/16」容易让人以为 16 个真实模型任务全过，准确口径是 **14/14 真实模型 + 2/2 离线 mock reliability**。另外 [release-1.0.md](file:///Users/belos/code/personal/kern/docs/upgrade/release-1.0.md#L13) 写「16+1 任务」，同文件 [release-1.0.md](file:///Users/belos/code/personal/kern/docs/upgrade/release-1.0.md#L102) 又写「未强行扩充 16 任务集」，自相矛盾。
  - **quick 口径与测试数口径**：`package.json` 的 `eval:quick`（[package.json](file:///Users/belos/code/personal/kern/package.json#L18)）不带 `--mock`，6 个 quick 任务里只有 1 个是 mock、5 个是真实模型任务（`eval:quick` 会联网消耗真实 API Key），因此 release 标准 3 的「KernBench quick 与 mock reliability 通过」不能作为离线检查理解（`docs/evals.md` 第 15 行也只写「quick 子集」，未明确提示会调真实付费端点）。测试数上 `AGENTS.md:36` 写 `bun test packages` 是「全部测试」，实际为 349 条（`bun run test` 含 `evals/runner` 才是 378）。
- **建议**：修正 `nbsp` 测试期望为 `' '` 并改实现为 `' '`（顺带给 `<p>a&nbsp;&nbsp;b</p>` 不断行加断言）；为上述 6 类负路径补集成测试（每条 15–40 行即可，不用上企业级矩阵）；`runner` 输出基线 summary 时同时记录 `dirtyDiffHash` 或在报告里显式标注 `真实模型 14/14 + mock 2/2`；文档统一测试计数口径（349 packages + 29 evals = 378）。

#### P2-16 工程机器校验未生效且脚本可被伪造 change-id 绕过；单个 change 打包 8 个跨包主题

- **位置**：[check-spec-first.mjs](file:///Users/belos/code/personal/kern/scripts/check-spec-first.mjs#L18-L54)、[spec-first.md](file:///Users/belos/code/personal/kern/.agents/rules/spec-first.md#L41-L45)、[git-commit-message.md](file:///Users/belos/code/personal/kern/.agents/rules/git-commit-message.md#L12-L15)、[release-1.0.md](file:///Users/belos/code/personal/kern/docs/upgrade/release-1.0.md#L137)
- **实测事实**：
  - **无 CI、hook 未启用**：仓库无 `.github/` 目录；`git config --get core.hooksPath` 为空（UNSET）；`.git/hooks` 只有 `.sample` 文件。也就是说 `bun run check` 和 spec-first 校验完全靠自觉执行，没有机器兜底。
  - **脚本只认正则字符串**：21 行只要提交信息里出现匹配 `change/YYYYMMDD-xxx` 的字样就 `exit(0)`，**不检查 `docs/changes/<id>/` 目录是否存在、不检查 `proposal.md` 状态是否为「已确认」**。隔离临时 git 仓实测：暂存 3 个源码文件时，写 `(change/20990101-does-not-exist)` 直接放行（exit 0）。
  - **只看 staged 且阈值可拆**：23 行只查 `git diff --cached`（当前 1.0 全部改动未暂存时跑脚本直接 exit 0）；每次提交控制在 <3 个非测试文件（例如 2 个源码 + 任意多 `package.json`）就不触发。且 excludePatterns 中 `/^package\.json$/`（36 行）只排除根 `package.json`，**`packages/foo/package.json` 会被误算成「非测试代码文件」**而推高计数。
  - **单 change 大杂烩**：`20261231-kern-1.0` 一个目录装了扩展 hooks、confirm、`@kern/tools` 新包、Skills、`@kern/mcp` 新包、Markdown、SDK、版本发布共 8 组跨包变更，与 `release-1.0.md:137`「**每个**跨文件/跨包切片开工前按 spec-first 写三层变更文档」及 `git-commit-message.md:14`「每次提交只包含同一逻辑主题…避免一个大杂烩 commit」不一致。模板要素也不全：`proposal.md` 影响面只列到包目录，`design.md` 缺精确的改动/新增/删除文件清单，`tasks.md` 是单行汇总勾选而非逐项「目标 → 涉及文件 → 验收点」（对照 `spec-first.md:23-25`）。
  - 公允说明：三层文档 mtime 早于源码首次修改 mtime（约早 1 分钟），`proposal.md` 声明已获用户授权；是否严格满足「产出后立即停止等用户确认」取决于当时的会话指令，本报告不作无证据推断，只指出上面可验证的文件与机器闸门事实。
- **建议**：若要把 spec-first 当成真正闸门（而非自觉公约），至少在本地跑一次 `git config core.hooksPath .githooks`，并加一个最小 CI workflow 跑 `bun install --frozen-lockfile && bun run check`；`check-spec-first.mjs` 的正则命中后校验 `docs/changes/<id>/proposal.md` 存在且包含 `已确认`，excludePatterns 改为 `/^package\.json$/` 加 `/^packages\/[^/]+\/package\.json$/`。后续提交 1.0 时按逻辑拆成多个独立提交（如：① `@kern/tools` 包与扩展 tools 接线；② 扩展 hooks/confirm/protect-env；③ Skills；④ `@kern/mcp` 包与接线；⑤ TUI Markdown；⑥ SDK/文档/版本/评测基线），各自带对应 change-id（可以为本批次补按主题命名的归档文档，或在已有 1.0 设计文档下按子标题拆分索引），不要为了过钩子一次性 `git add .`。

#### P2-17 文档与 1.0 发布收尾「已完成」勾选失实：upgrade 三件套、README、not-doing、SVG、AGENTS、teaching 大面积矛盾

- **勾选位置**：[release-1.0.md](file:///Users/belos/code/personal/kern/docs/upgrade/release-1.0.md#L31)（「文档与教学 ✅ 完成…teaching HTML」）、[release-1.0.md](file:///Users/belos/code/personal/kern/docs/upgrade/release-1.0.md#L157)（`[x] README/architecture/upgrade 文档同步`）、[tasks.md](file:///Users/belos/code/personal/kern/docs/changes/20261231-kern-1.0/tasks.md#L12)（T8 `[x]`）。
- **核实到的具体矛盾清单**（均有行号，可直接逐条修）：

| 文件与位置 | 矛盾内容 | 严重度归属 |
| --- | --- | --- |
| [outline.md](file:///Users/belos/code/personal/kern/docs/upgrade/outline.md#L5-L37) | 第 5 行写「322 条测试」、第 17 行写「293 pass」、第 37 行又写「上述保留项已完成」；第 28–32 行表格仍把 M4b/M4c/M6/M7/E2 全部标为 **「冻结 / 可选」**；正文 `:69`、`:81`、`:99–106`、`:125–145`、`:155–163` 仍写 M4c/M6/Markdown 「待开始 / 待实现 / P3 暂不排期」——**同一页第 37 行说已完成、表格和正文说冻结未做** | P2 |
| [README.md](file:///Users/belos/code/personal/kern/docs/upgrade/README.md) 与 [p3-breakdown.md](file:///Users/belos/code/personal/kern/docs/upgrade/p3-breakdown.md) | 本次只加了 2 行脚注/1 行补充，`README` 里程碑表仍把 M4b/M4c/M6b/M7 标「P3 冻结」，`p3-breakdown` 第 3 行仍写「P3 全部为冻结 / 可选，当前不排期」 | P2 |
| [not-doing.md](file:///Users/belos/code/personal/kern/docs/upgrade/not-doing.md#L43-L60) | 第 44 行仍写「保留现有 **322 条测试**」；第 60 行把「**`--tools` 接线**」列入「已重新纳入并保留」功能，而 release-1.0 明确 B4 `--tools` 暂缓不做、代码中也无 `--tools` | P2 |
| [README.md](file:///Users/belos/code/personal/kern/README.md#L43-L56) | 第 47 行 `src/env.ts`（属于 `@kern/cli`）被排在 `@kern/tui` 表格最后一行，视觉上归到 tui 包 | P3 |
| [README.md](file:///Users/belos/code/personal/kern/README.md#L243-L269) | 「最小扩展机制」仍写「可用**三个 API**」（`registerTool` / `onBeforeToolCall` / `setStatus`），与同文件 53 行刚写的 `on` / `appendEntry` / `appendSystemPrompt` / `confirm` 直接冲突；示例 import 类型路径仍是旧 runner 相对路径，若用户把代码块复制到别处跑不通 | P2 |
| [README.md](file:///Users/belos/code/personal/kern/README.md#L301-L313) 与 [README.md](file:///Users/belos/code/personal/kern/README.md#L377-L387) | 第 301 行写 Harness 只有「四个内置工具」（默认实为 4+5=9）；第 310 行 PI 对照表仍写「最小扩展运行时（三 API）；**skills**/themes/packages **未含**」；第 381–386 行路线图仍写 M4b/M4c/M6「P3 冻结可选」、M7 把已完成的 D2 SDK 导出和未做 RPC 混写 | P2 |
| [architecture.svg](file:///Users/belos/code/personal/kern/docs/assets/architecture.svg) 与 [architecture.md](file:///Users/belos/code/personal/kern/docs/architecture.md#L250-L285) | SVG 仍只画 4 个包（cli/agent/ai/tui）、写「内置工具(4)」（第 25 行）、ExtensionRunner 只标「工具/hooks/setStatus」（第 37 行），无 `@kern/tools`、`@kern/mcp`、Skills、Markdown/Confirm；`architecture.md:256` 写「与 PI session v3 兼容」而本文 154 行是 `SESSION_VERSION = 2`；281 行组件对照漏 `markdown-text` / `confirm-panel` | P2（SVG 与文本主架构图不一致）/ P3 |
| [AGENTS.md](file:///Users/belos/code/personal/kern/AGENTS.md) | 第 10 行仍写「三层包 ai→agent→cli」、第 24 行「运行时依赖 0 个」（未注明 tui 例外）、第 25–26 行依赖方向与 paths 只列 3 个老包；目录速览表（61–67 行）缺 `packages/tui`、`packages/tools`、`packages/mcp`，cli 仍写「4 个内置工具」；第 34–35 行注释 `oxlint packages` / `oxfmt --write packages` 漏了实际脚本中的 `evals`（[package.json](file:///Users/belos/code/personal/kern/package.json#L14-L15)）；36 行 `bun test packages` 写成全部测试（349 vs 378） | P2 |
| teaching HTML：`02`、`05`、`07` 等 | [02-architecture-monorepo.html](file:///Users/belos/code/personal/kern/docs/teaching/02-architecture-monorepo.html) 仍写「默认 CLI 只带 4 个核心工具」、把 TUI 当未来包、`agent-loop.ts` 仍写 698 行（D18 已拆出 `tool-execution.ts`）；[05-cli-package.html](file:///Users/belos/code/personal/kern/docs/teaching/05-cli-package.html) 写「第一版 CLI 只做了单分支顺序追加…为未来做好准备」（已有 v2 compaction/branch/fork）、AGENTS.md 只提读 cwd（漏向上注入）、`cli.ts` 写「245 行」（实际 **708 行**）；[07-self-test.html](file:///Users/belos/code/personal/kern/docs/teaching/07-self-test.html) 仍写「还没暴露切换叶子的界面命令」（已有 `/branch`）、把 ExtensionRunner/TUI/compaction 写成「下一课/未来实现」。全部教学 HTML 没有 1.0 新特性的独立讲解页或更新说明 | P2（与 release 标准 1、5 的勾选直接冲突） |
| TUI `/help` 与 `protect-env` 描述 | `controller.ts` 的 `/help` 面板（428–439 行）漏列 `/skill:<name>`；`README.md:53` 与 `architecture.md:243` 对 bash 是「硬拦截」还是「保守提示」描述不一致（见 P2-10） | P3 |

- **影响**：这不是「文档少写了几个新特性」的小瑕疵，而是**读者打开同一个文件会看到互相否定的两句话**（例如 outline 第 28 行「冻结」与第 37 行「已完成」）。AI 协作者读 `AGENTS.md` 和 README 时也会被误导去按「3 包 4 工具」理解和修改代码。因此发布标准 5 不能勾选，建议修复全部 P2 文档项后再打 tag。

#### P2-18 `runAgentLoopContinue` 原地篡改调用方传入的 `context.messages` 数组

- **维度**：正确性 / 接口副作用（与 `runAgentLoop` 行为不一致）
- **位置**：[agent-loop.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent-loop.ts#L74-L86)（`runAgentLoop` 显式拷贝 `messages: [...context.messages, ...prompts]`）vs [agent-loop.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent-loop.ts#L113-L119)（`runAgentLoopContinue` 写 `{ ...context }` 浅拷贝，共享同一个 `messages` 数组引用；随后 [agent-loop.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent-loop.ts#L158) 的 `push` 与 [agent-loop.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent-loop.ts#L255-L270) 的末位覆写直接改原数组）
- **实测证据**（R3）：传入 `callerMessages` 初始长度为 1（`[user]`），`await runAgentLoopContinue(...)` 返回后调用方手里的原数组长度变成了 **2**（`['user', 'assistant']`）。
- **影响**：`Agent.continue()` 因为走了 `createContextSnapshot()` 做了 `.slice()` 没踩到，所以测试全绿；但低层公开 API 的直接调用方若在调用后复用原 `context.messages`（例如当作只读初始上下文重跑），会发现数组已被后台循环悄悄改写，两次运行互相污染。`context.tools` 虽未原地 push，但浅拷贝共享引用也建议一并拷贝保持对称。
- **最小修复建议**：第 114 行改为 `const currentContext: AgentContext = { ...context, messages: [...context.messages], tools: [...context.tools] }`（与 `runAgentLoop` 第 83–86 行对齐），补一条「调用前后入参数组引用内容与长度不变」的单测。

---

### 6.3 P3 — 可选改进与小瑕疵（12 项）

| 编号 | 问题与证据 | 位置 | 建议 |
| --- | --- | --- | --- |
| P3-1 | SSE 规范允许一个 event 多行 `data:` 按 `\n` 拼接后再 parse，当前逐行独立 `JSON.parse`，多行 data 会报 `Invalid SSE JSON chunk`；此外 `message_start` / `message_update` 的 `message` 是 `{...partialMessage}` 浅拷贝，`content` 数组共享引用，订阅者把事件存起来稍后读 `message_start.message` 会发现 text 已变成最终全文 | [openai-compatible.ts](file:///Users/belos/code/personal/kern/packages/ai/src/providers/openai-compatible.ts#L429-L443)、[agent-loop.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent-loop.ts#L235-L260) | 按 SSE event 边界（空行分隔）聚合多行 `data:`；事件里 `message` 快照拷贝 content 数组（`{...msg, content: [...msg.content]}`） |
| P3-2 | 工具执行批次中途 abort 后，`runLoop` 没有立刻检查 `signal.aborted`，而是带着未完成工具空位或刚生成的 aborted toolResult 再进一轮 `streamAssistantResponse`，由 Provider 立即返回 aborted，多产生一对空 `aborted` 的 `message_start/end` 噪音；若自定义 `streamFn` 不遵守 `signal` 且持续返回 toolUse，循环会一直空转 | [agent-loop.ts](file:///Users/belos/code/personal/kern/packages/agent/src/agent-loop.ts#L178-L195)、[tool-execution.ts](file:///Users/belos/code/personal/kern/packages/agent/src/tool-execution.ts#L155-L164) | 工具批次结束后或 inner loop 顶部检查 `signal?.aborted`：补齐必要 toolResult 后直接 break 并 emit `agent_end` |
| P3-3 | print 模式两轮 thinking 之间若没有 `text_delta`（只执行了工具），下一轮 thinking 不会换行分隔，直接粘在上一轮思考文本后；工具摘要写 `stderr` 却用 `process.stdout.isTTY` 决定 ANSI 颜色（stdout 是 TTY、stderr 重定向到文件时 stderr 带颜色码） | [print-mode.ts](file:///Users/belos/code/personal/kern/packages/cli/src/print-mode.ts#L65-L79)、[print-mode.ts](file:///Users/belos/code/personal/kern/packages/cli/src/print-mode.ts#L84-L111) | 在 `tool_execution_start` 或 `thinking_end` 时也调用 `closeThinking()`；为 stderr 单独算 `stderrIsTTY` |
| P3-4 | `glob` / `ls` 缺目录时 `statSync` 直接抛裸 ENOENT（不像 grep 有 `Path not found: ...`）；两者都是先全量 `scanSync`/`readdirSync` 再切 500 条；`ls` 用 `localeCompare` 而 `glob` 用 `.sort()`，排序规则不一致；`readTodosFromSession` / `TodoStore.read` 用 `catch { return [] }` 静默吞读异常无日志 | [glob.ts](file:///Users/belos/code/personal/kern/packages/tools/src/glob.ts#L30-L39)、[ls.ts](file:///Users/belos/code/personal/kern/packages/tools/src/ls.ts#L25-L42)、[todo-store.ts](file:///Users/belos/code/personal/kern/packages/cli/src/todo-store.ts#L35-L40) | 预检 `existsSync` 给友好错误；排序统一用 `.sort()`；todo 读取 catch 加 `warn` 或让异常显式暴露 |
| P3-5 | Skills 多行 YAML 写法 `description: >`（或 `>-`）被解析成字面字符串 `">"` 并作为合法 description 注入 system prompt（外部 SKILL.md 常见写法；本仓 skills 目前都是单行所以自测没暴露）；技能目录下坏符号链接使 `statSync` 在 try 外抛错导致 `discoverSkills` 整体失败；`discoverExtensionFiles` 同样在 try 外 `statSync`（[cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L495) 调用处也没包 try） | [skills-format.ts](file:///Users/belos/code/personal/kern/packages/cli/src/skills-format.ts#L39-L46)、[skills.ts](file:///Users/belos/code/personal/kern/packages/cli/src/skills.ts#L26-L31)、[loader.ts](file:///Users/belos/code/personal/kern/packages/cli/src/extensions/loader.ts#L18-L23) | 手写解析遇到 `>` / `>-` 值时把后续缩进行拼接（或遇到空值/`|`/`>` 判无效并 warning 跳过，至少别把 `">"` 当描述注入）；目录遍历 `statSync` 放进 try 内 |
| P3-6 | MCP 边角兼容与协议细节：`protocolVersion` 写死 `2024-11-05` 且忽略 `initialize` 返回的协商版本；`#handleLine` 只处理 `typeof id === 'number'`（服务端主动 `ping` 等请求不回包）；abort/timeout 只在本地 reject 不发 `notifications/cancelled`；`#buffer` 对无换行超长输出无上限；多个 server 串行 `await connect()`，若某 server 不响应启动阶段最坏阻塞 N×(initialize 30s + list 30s)；`adapter.ts` 未校验 `raw.content` 是数组（server 若违反协议返回字符串会按字符迭代生成多条文本）；`clientInfo.version` 写死 `'1.0.0'` | [client.ts](file:///Users/belos/code/personal/kern/packages/mcp/src/client.ts#L85-L92)、[client.ts](file:///Users/belos/code/personal/kern/packages/mcp/src/client.ts#L154-L209)、[client.ts](file:///Users/belos/code/personal/kern/packages/mcp/src/client.ts#L270-L282)、[mcp.ts](file:///Users/belos/code/personal/kern/packages/cli/src/mcp.ts#L91-L100)、[adapter.ts](file:///Users/belos/code/personal/kern/packages/mcp/src/adapter.ts#L16-L25) | 保持极简范围：读取并记录 `initialize` 返回的 `protocolVersion`；对带 `method` 且带 `id` 的请求回 JSON-RPC `-32601` Method not found 避免对端傻等；多 server connect 改 `Promise.all` 并行；`raw.content` 非数组时给兜底文本/报错；版本号复用统一常量 |
| P3-7 | `ExtensionRunner.load` 若第 2 个扩展 factory 抛错，第 1 个已注册的 tools/handlers 不回滚（CLI 失败后丢弃整个 runner 不受影响，仅影响 SDK 直接复用同一 runner 调 `load`）；`context` handler 返回非数组时静默保留旧值无告警 | [runner.ts](file:///Users/belos/code/personal/kern/packages/cli/src/extensions/runner.ts#L80-L151)、[runner.ts](file:///Users/belos/code/personal/kern/packages/cli/src/extensions/runner.ts#L252-L262) | `load` 失败时抛出错误已在调用方处理，可文档注明「失败后 runner 状态视为部分加载不可用」；非数组返回值加 `reportHandlerError` 风格 stderr 提示 |
| P3-8 | `main()` 约 386 行、`runCommand()` switch 约 206 行，参数/环境解析、扩展与 MCP 启动、session 组装、prompt 拼装都挤在一个函数里——这是 P1-7/P1-8/P2-6 顺序错误集中爆发的结构性原因 | [cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L314-L700)、[controller.ts](file:///Users/belos/code/personal/kern/packages/cli/src/interactive/controller.ts#L244-L450) | 抽出纯组装函数 `prepareRuntime(args)`（纯校验+计划，不建会话文件/不 spawn 进程）与 `startResources(plan)`（持有 disposer 列表统一注册到 try/finally），逻辑会更线性且可单测 |
| P3-9 | 非交互模式 `confirm` 未绑定时静默返回 `false`，没有 release 3.1 要求的「并给出清晰 reason」提示；ConfirmPanel 底部提示没写 Ctrl+C（修好 P1-6 后应同步更新按键提示） | [runner.ts](file:///Users/belos/code/personal/kern/packages/cli/src/extensions/runner.ts#L138-L140)、[confirm-panel.tsx](file:///Users/belos/code/personal/kern/packages/tui/src/components/confirm-panel.tsx#L19) | 非交互返回 false 时写一次 stderr `Warning: 非交互模式不支持 confirm 弹窗，已自动拒绝: <title>`（注意 JSON 模式写 stderr 不污染 stdout）；补充按键说明 |
| P3-10 | SDK 模块解析前提未写进 README：根 `node_modules` 无 `@kern/*` 链接、六包均 private，仓库外直接 `import '@kern/cli'` 会失败；`@kern/tools` / `@kern/mcp` 把 type-only 的 `@kern/agent` 放在 `dependencies` | [README.md](file:///Users/belos/code/personal/kern/README.md#L59-L78)、[package.json](file:///Users/belos/code/personal/kern/packages/tools/package.json)（`@kern/tools`）、[package.json](file:///Users/belos/code/personal/kern/packages/mcp/package.json)（`@kern/mcp`） | README SDK 段补一行「需在 monorepo 内（tsconfig paths）或将包 link 后使用」；type-only 内部依赖可移到 `devDependencies` |
| P3-11 | 根 `package.json` 的 `@types/bun` 写 `"latest"`（lockfile 固定了当前版本，但重建 lockfile 时会无约束拉取新主版本类型）；`MarkdownText` 每次渲染对所有历史块全量重新 `parseMarkdown` 无 memo | [package.json](file:///Users/belos/code/personal/kern/package.json#L22-L27)、[markdown-text.tsx](file:///Users/belos/code/personal/kern/packages/tui/src/components/markdown-text.tsx#L48)、[chat-view.tsx](file:///Users/belos/code/personal/kern/packages/tui/src/components/chat-view.tsx#L51-L69) | `@types/bun` 改为与当前锁定版本一致的 semver range；`MarkdownText` 用 `memo` 包裹 + `useMemo` 按 `text` 缓存解析结果 |
| P3-12 | `AGENTS.md` / `README` 帮助与命令发现细节：`help.ts` 的 `--help` 未提示 `.kern/mcp.json` 与默认 9 工具（新用户装完 MCP 后看 `--help` 不知道放哪配置）；TUI `/help` 漏 `/skill:`（已在 P2-17 表尾提及，此处不重复计问题，仅作合并提醒） | [help.ts](file:///Users/belos/code/personal/kern/packages/cli/src/help.ts) | 在 CLI `--help` 增加 2–3 行「配置文件与默认工具」说明（含 `.kern/mcp.json`、`/skill:`） |

---

## 7. 专项分析：为什么「378 全绿 + KernBench 16/16」仍然不能放行

这是本次审查最值得你作为项目作者思考的一点（也正好呼应 `decisions.md` 和你自己的 Lessons Learned）：

### 7.1 测试金字塔在「纯函数与 happy path」很密，在「生命周期负路径」断层

- **强项**：纯函数测试（`markdown.test.ts`、`skills-format.test.ts`、`stats-provider.test.ts`、`compaction.test.ts`）与组件测试（Ink testing-library）数量充足、断言具体，不是形式主义快照；evals runner 的沙箱拷贝、git baseline 捕获 ignored/committed 改动、脱敏与 proxy 注入 key 都有对应单测。
- **断层**：`Agent` / `AgentSession` 测试大量用 `fauxProvider` 按顺序返回脚本化响应，其中错误测试多用 faux 的 `stopReason: 'error'` 走「正常 error 事件流」路径（[openai-compatible.test.ts](file:///Users/belos/code/personal/kern/packages/ai/src/providers/openai-compatible.test.ts) 与 agent-loop 测试也类似），绕过了 **Promise reject / hook 抛错 / 工具执行中被 dispose** 这三条会真正打断循环控制流的异常路径。
- **规律**：这次 9 个 P1 里有 7 个都不是「算法写错了」，而是「**异步 Promise reject、外部 abort、子进程不听话、启动中途失败**时，收尾代码跑没跑到」。这类 bug 单测 happy path 天然看不见，必须用**对抗性桩**测试：
  - 永不 resolve 的 Promise（测超时是否包全链路）
  - 忽略 `signal` 的工具与忽略 SIGTERM 的子进程（测取消是否强制生效）
  - 在 `beforeToolCall` / `afterToolCall` / 事件 listener 里 throw 的钩子（测循环是否仍给每个 toolCall 配对 toolResult）
  - 启动链第 N 步故意失败，检查第 1..N-1 步申请的资源（文件、进程）是否全部释放
  建议把这 4 类「对抗性测试模板」写进 `.agents/skills` 或测试规范，比单纯追求测试条数有效得多。

### 7.2 Dogfooding 契约自审的重要性（`nbsp` 案例）

`html-to-text` 的 5 个测试全过，但测试期望本身把 `&nbsp;` 定义成了换行（[html-to-text.test.ts](file:///Users/belos/code/personal/kern/packages/tools/src/html-to-text.test.ts#L24-L25)）。本地模型严格遵守了「不要改测试」的纪律，于是交付了一个 100% 符合契约、却在网页语义上错误的实现。

这说明 dogfood 分工里强模型除了「写测试契约」和「diff review 实现」外，还漏了第三步：**契约本身上线前的领域 sanity check**（特别小心实体表、编码映射、时区、单位换算这类「看似琐碎的常量表」，模型生成测试时容易凭语感把 `nbsp` 和 `br` 搞混）。审查实现 diff 时顺带看测试期望表，就能拦住这类错误。同样 `markdown.ts` 的测试只测了单层 `*it*` 和 `` `code` `` 各自成立，没测「code span 里出现 `*`」这种跨标记干扰（实测立刻出错），说明纯函数 dogfood 测试用例的**交叉组合**也要补 2–3 条。

### 7.3 KernBench 对 harness 日常可靠性的覆盖边界

KernBench 的 16 个任务主要测「模型 + harness 在正常单次运行中完成编码任务的能力」，它不会主动触发：
- TUI 交互按键（Esc / Ctrl+C / Confirm 浮层按键 / `/exit` 运行中退出）
- 用户在流式中按 Ctrl+C 杀 `bash` 孙进程
- 连续 `/new` / `/branch` / `todo_write` 切换后的 system prompt 状态
- 启动失败后的下一次 `--continue`
- MCP server 关闭时不配合退出的场景

所以 **KernBench 16/16 全过是「模型解题链路健康」的好证据，但不是「交互与生命周期无缺陷」的证据**。release-1.0 把 KernBench 基线当作 1.0 质量背书之一没有问题，但不能用它替代上述交互与异常路径的集成测试。另外基线 JSON 里的 `kernCommit` 仍是旧提交 + dirty，正式发版建议顺序改为：**先修代码 → 提交代码（获得干净 commit hash）→ 跑全量基线 → 把基线 JSON 随文档一起小提交（或在 tag 提交信息里记录基线 runId）→ 打 tag**，这样 tag 对应的代码与基线可精确对应。

---

## 8. 八维工程质量画像与补充维度

按 `code-review-dimensions` 八维 + 仓库级治理补充维评分（10 分制，附证据，非模块平均分）：

| 维度 | 得分 | 一句话依据（双向证据） |
| --- | --- | --- |
| 1. 可读性 | **7.8** | 命名达意（`prepareToolCall` / `finalizeExecutedToolCall` / `shouldAutoCompact`）、早 return 清晰、注释解释「为什么」（如 `--no-api-key` 阻断 env key、Ink CI 陷阱）；扣在 `main()` 386 行、`runCommand` 200+ 行、部分函数单行过长 |
| 2. 一致性（含代码↔文档） | **4.5** | 同类机制在一处做防护另一处裸奔（`beforeToolCall` 有 catch 而 `afterToolCall` 没有；`context` handler 在 runner 有 catch 而低层 `agentLoop` 没 catch）；MCP 内部冲突跳过 vs 外部冲突退出；`/skill:` 空 body 在 print 与 TUI 处理不同；文档大面积自相矛盾（P2-17） |
| 3. 正确性 | **5.5** | 主路径消息转换、usage、compaction 边界、参数优先级正确；但 9 个 P1 涉及核心协议配对、持久化恢复、模式输出与取消正确性 |
| 4. 健壮性 | **5.2** | HTTP 非 2xx/坏 SSE/缺 finish_reason 都有错误编码；但多个「永不 settle」点（`agentLoop` reject、Confirm abort、`compact` streamFn、`MCP.close`），多处 `catch{}` 静默吞错（grep 吞 abort 最典型） |
| 5. 耦合（解耦与分层） | **8.8** | 全项目最强项：`ai`/`agent` 0 运行时依赖、源码零改动、无插件注册表；`tui` 纯视图不依赖 `cli`；`cli` 不直接碰 `react`/`ink`；扩展全在 `cli` 通过函数回调组合。唯一小瑕疵是 `todo` 与 prompt 生命周期耦合在 CLI 字符串快照而非 session 状态上 |
| 6. 抽象 | **7.2** | `createXTool(cwd)` 工厂统一、纯函数与控制器分离、adapter 归约抽离干净、未发现重复造通用框架（`ctx.confirm` 不做队列、不做策略矩阵符合克制原则）；扣在启动组装缺少分阶段抽象，全堆在 `main` 顺序块 |
| 7. 性能与资源效率 | **6.8** | SSE 增量流式、30ms 合帧、JSON 模式剥 `partial`、`SessionManager.list` 只读首行 header 且限 1MB，这些都很好；扣在 `web_fetch` 和 `bash` 全量读内存后截断、Markdown 每帧全量重解析历史、多 MCP server 串行连接 |
| 8. 安全（按个人项目定位） | **7.0** | 扩展默认不信任项目目录、`--no-api-key` 防云端 key 发本地、evals auth proxy 隔离真实 key 且沙箱 scrubbed env、`.env` 在 gitignore、rg 参数数组带 `--`；扣在 schema `in` 原型链绕过、不可信 MCP schema 无降级放行校验、`protect-env` 示例正则误漏（虽已声明非安全边界） |
| 补：类型纪律 | **9.0** | `strict` + `noUncheckedIndexedAccess` + `noImplicitOverride` + `verbatimModuleSyntax`；非测试源码 0 处 `:any` / `as any`、0 处 `@ts-ignore`；少量 `as` 用于 JSON 边界解析有类型收窄配合 |
| 补：依赖健康 | **8.5** | 仅 `tui` 依赖 `ink@8.0.0` + `react@19.3.1`（精确锁定），其余包运行时第三方依赖全为 0；开发工具链 `oxlint` / `oxfmt` / `typescript@^7.0.2` 现代且轻量；`@types/bun: latest` 是小瑕疵 |
| 补：测试有效性 | **6.8** | 断言真实、沙箱与 proxy 测试认真；但对抗性负路径缺失、dogfood 契约未审领域语义（`nbsp`） |
| 补：工程化与版本治理 | **5.8** | 本地 `bun run check` 一键覆盖 tsc/lint/format/test/eval:validate 值得肯定；但无 CI、hooks 未启用、spec-first 脚本伪造 id 可过、基线 commit 指向旧 HEAD 且 dirty；提交历史本身 Conventional Commits 比例高（历史已提交部分） |

---

## 9. 发布建议与行动优先级

### 9.1 最小发布放行门槛（建议严格执行）

以下三件事做完之前，**不要执行 `git commit` / 不要打 `v1.0.0` tag**：

1. **修完 9 个 P1 代码/验收项（P1-1 ~ P1-9），每项至少配 1 条能先红后绿的回归测试**（P1-9 配开关关闭组件测试）。
2. **修完会直接影响 1.0 日常主路径与承诺的 P2 子集**：
   - 强烈建议随 1.0 一起修（改动面小、收益极高）：P2-1（Provider 永不 throw）、P2-2（tool_calls 分片/索引）、P2-3（aborted 回放跳过）、P2-4（`Object.hasOwn`）、P2-5（compact 超时包全 Promise）、P2-6（todo prompt 动态刷新与 `/new` 隔离）、P2-7（非 TTY `-i` 回落与 max-turns 退出码）、P2-8（`open`/continue 预验证 `buildMessages`）、P2-9（扩展 `session_start` 时序）、P2-10（protect-env 字符串规则）、P2-11 的吞 abort 与 JS 预检部分、P2-13 的 schema 降级与冲突跳过、P2-15 的 `nbsp` 契约错误。
   - 可与文档取舍一起决定：P2-14 Markdown 的「长行截断」二选一（实现截断或改 release 文案允许折行），围栏判定 `^```\s*$` 建议顺手改掉（一行正则），嵌套粗斜体若不实现就在文档注明「不支持嵌套样式」。
   - 文档 P2-17 中的**正文矛盾项**（outline 表格、README 三 API / Skills 未含 / 路线图、not-doing 的 `--tools` 与 322、architecture.svg、AGENTS 包表）在 1.0 tag 前必须改掉；teaching HTML 全量重编工作量大，1.0 前至少要修正明显错误的「未来实现 / 未含 / 只读 cwd / 245 行」断言并加一段「1.0 新增能力导读」链接到 README 与 architecture 对应章节，或者把 release 标准 1 的「可读文档」明确落在 README + architecture + change design 而不虚标 teaching 已同步。
3. **验证与提交收尾**：
   - `bun run format` → `bun run format:check` → `bun run check`（及 `NO_COLOR=1 bun test packages evals/runner`）全绿。
   - 用本地或真实模型做一次快速冒烟：`-p`、`--json`、真实 PTY TUI（含 Confirm Ctrl+C/Esc、自动压缩中 Esc、运行中中断 bash 孙进程、退出后 `ps` 无 MCP/bash 残留）。
   - 按逻辑分批提交（不要一个大杂烩 commit）：`feat(tools)`、`feat(cli): 扩展 hooks` / `feat(cli): skills` / `feat(mcp)` / `feat(tui): markdown` / 内核修复 `fix(agent)` / 文档与版本 `chore(release)`，提交信息按规则带对应 change-id；若你确认启用 git hooks，先执行 `git config core.hooksPath .githooks`（建议同时补最小 CI 跑 `bun run check`）。
   - 代码提交干净后重跑一次真实全量 KernBench（若决定重跑）使基线关联到干净 commit（或在基线/文档明确记录 commit hash 与 dirty=false），确认基线口径写明「真实模型 14/14 + mock 2/2」（或按当时任务数）。
   - **经你明确确认后再执行**打 tag：`git tag -a v1.0.0 -m "Kern 1.0.0"`（本报告不会代你 commit 或 tag）。

### 9.2 修复顺序建议（按 风险 × 改动面 排序）

| 批次 | 内容 | 原因与相互依赖 |
| --- | --- | --- |
| **第一批：先修内核与配对不变量** | P1-1（`agentLoop` catch 闭合流）、P1-2（`afterToolCall` catch + `handleRunFailure` 正确补偿）、P2-3（回放跳过 error/aborted）、P2-18（`runAgentLoopContinue` 数组拷贝）、P1-3 的会话侧「配对自愈规范化」、P3-2（工具批次后检查 abort 立即收尾） | 这是地基。先把「任何情况下每个 assistant toolCall 都有配对 toolResult、循环结束必有终止事件」做成内核不变量，后面 CLI 的 dispose/branchTo 修复直接复用，不会各写一套补丁 |
| **第二批：修取消与资源释放链** | P1-4（bash 进程组 + 流式限长）、P1-5（auto-compact abort 不继续 prompt）+ P2-5（compact 超时包 `streamFn`）、P1-6（confirm Ctrl+C 优先 + `session.abort` 联动 resolve）+ P3-9（非交互 reason）、P1-7（MCP close 限时强杀 + try/finally 覆盖全启动） | 共享同一个测试工具箱：忽略 abort 的工具桩、忽略 SIGTERM 的进程桩。全部用真实子进程 PID 与 `ps`/`kill(pid,0)` 做硬断言，不靠 sleep 猜 |
| **第三批：修启动顺序与模式一致性** | P1-8（先校验后建 session + continue 跳过空壳）+ P2-8（预验证 `buildMessages`）+ P2-7（非 TTY 回落与 max-turns）+ P2-6（todo 动态区段与 `/new` 隔离）+ P2-9（`session_start` 时序与动态 prompt sections） | 这几项共同指向一个解法：把 [cli.ts](file:///Users/belos/code/personal/kern/packages/cli/src/cli.ts#L468-L660) 的「无资源副作用准备（pure plan）」与「有资源启动（副作用阶段）」分开，动态 prompt sections（扩展 append / Skills 索引 / todo）在请求前统一组装。一次理顺可同时消掉 5 个问题，不必零散打补丁 |
| **第四批：补 1.0 明示承诺与工具正确性小项** | P1-9（Markdown 开关）、P2-14（Confirm 限高 + 围栏正则 + 行内解析顺序）、P2-11（grep 预检/吞 abort/glob 一致性）、P2-12（web_fetch 流式字节上限）、P2-13（MCP schema 诊断降级 + 重名跳过 + TUI stderr 缓冲）、P2-15（`nbsp` 修正 + 负路径补测）、P2-1/P2-2/P2-4 | 大多是单文件、局部小改动，改完 `@kern/tools`、MCP、Markdown 和 `@kern/ai` 的分数都能升到 8 分档 |
| **第五批：文档对齐、基线与发布** | P2-16（脚本校验真实 change 目录 + 启用 hook/最小 CI）、P2-17（全部文档/SVG/AGENTS/teaching 矛盾清理）、重跑全量基线关联干净 commit、分批提交、经你确认后打 `v1.0.0` | 文档最后改，避免代码还没定稿又改一遍文档；提交前用脚本核对所有文档中的测试数、包数、工具数、版本号一致 |

### 9.3 不建议在 1.0 前顺手做的事

保持你的范围收敛纪律，以下不要因为本报告长而膨胀进 1.0：

- 不实现 `not-doing.md` 已排除的权限矩阵、审计、完整沙箱、SSRF 全面防护、MCP HTTP/resources、Git 快照、RPC。
- 不为 Markdown 引入第三方 markdown 解析库（保持 0 新依赖，手写状态机修交叉标记即可）。
- 不做大规模测试覆盖率百分比门禁、mutation testing、多平台 CI 矩阵（补上面点名的负路径集成测试即可）。
- 不为了修 `main` 太长而拆出一堆新目录和新抽象包；只在 `cli.ts` 内或同目录拆出 1–2 个纯组装/资源清理函数就够。

---

## 附：修复完成后的快速验收清单（可复制使用）

- [ ] 低层 `agentLoop` 在 `streamFn` reject 时发出 `agent_end`、闭合流、无 `unhandledRejection`（P1-1）
- [ ] `afterToolCall` 抛错后每个 `toolCall` 仍有 `toolResult`，下一轮 prompt 不 400，`agent_end.messages` 完整（P1-2）
- [ ] 工具执行中 `dispose()` / `/exit` 及 `branchTo` 到任意节点后，重开会话的 `buildMessages()` 无孤儿 `toolCall`（P1-3）
- [ ] `bash` 派生孙进程时 timeout 在超时后 1s 内返回且孙进程被杀死；CLI SIGINT 后无残留子进程（P1-4）
- [ ] 自动压缩期间 `session.abort()` 后不再发出正式用户 prompt 请求（P1-5）
- [ ] Confirm 打开时按 Ctrl+C（PTY）以及外部 `session.abort()` 都能在 1s 内结束当前运行，无悬挂 Promise（P1-6）
- [ ] MCP server 忽略 SIGTERM 时 CLI 退出不被卡死；`AgentSession` 构造失败与二次 Ctrl+C 后无 MCP 子进程残留（P1-7）
- [ ] 未知 `/skill:` 或扩展加载失败后不留空壳会话文件（或 `--continue` 跳过空壳），`--continue` 仍能恢复上一次真实对话（P1-8）
- [ ] Markdown 开关默认开启、可显式关闭回原始文本，并有组件测试；长行策略与 release 文案一致（P1-9 / P2-14）
- [ ] 非 TTY `-i` 不带 `--thinking` 不输出思考内容，`-i --json` 输出合法 JSONL，`--max-turns` 在 print/回落退出码均为 2（P2-7）
- [ ] `todo_write` 后下一轮 system prompt/上下文能看到最新未完成项，`/new` 后新会话不携带旧 todo（P2-6）
- [ ] `nbsp` 测试期望修正为空格；`grep` 预 abort 返回 abort 错误而非 `(no matches)`；`web_fetch` 流式限制下载字节数（P2-11 / P2-12 / P2-15）
- [ ] `bun run check` 与 `NO_COLOR=1 bun test packages evals/runner` 全绿；真实 PTY 冒烟通过；`ps` 无残留测试子进程
- [ ] README / outline / upgrade README / p3-breakdown / not-doing / architecture.md + SVG / AGENTS / teaching 中包数、工具数、API 清单、版本、测试数、功能状态不再互相矛盾；release 勾选与实际一致
- [ ] 代码按主题分批提交干净后记录 commit hash 与基线 runId，**经你明确确认后**打 `v1.0.0`

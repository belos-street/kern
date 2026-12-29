# Kern 后续升级大纲

> 定位：按「要做什么 → 对应详细文档 → 当前状态 / 缺口」汇总后续升级计划。
> 三条铁律、扩展挂点对照与里程碑总表见 [README.md](./README.md)；每个复杂变更动工前仍按 `spec-first` 在 `docs/changes/<change-id>/` 写三层文档。
> 最近更新：2026-12-29（当前基线：293 条测试通过）。
> **协议范围（D15）**：只支持 OpenAI Chat Completions 兼容端点；明确不内置 Anthropic Messages / OpenAI Responses / Gemini 等原生协议 Provider。

## 一、当前基线（已完成）

- **三层内核**：`@kern/ai` → `@kern/agent` → `@kern/cli`，内核 0 运行时依赖。
- **TUI（M5a 已基本完成）**：`@kern/tui` 基于 React Ink；对话流、流式思考块折叠、工具卡片、错误浮层、输入框历史 / IME 光标 / 聚焦动画 / 长输入视口、Spinner `useAnimation`、Overlay 滚动、双行状态栏、启动 Radio 选择器 `--choose`。
- **CLI 启动选项**：`--local`、`--reasoning-effort` / `KERN_REASONING_EFFORT`、`--context-window` / 本地 LM Studio 上下文自动探测、`-v` / `-tui`、彩色 `--help`。
- **最小扩展运行时**：`cli` 的 `ExtensionRunner` 已支持 `registerTool`、`onBeforeToolCall`、`setStatus`、`/plugins` `/tools` 面板；项目内 `.kern/extensions/*.ts` **默认不自动加载**，需显式 `--trust-project-extensions`（或显式 `--extension`）。
- **P0 安全与可复现性修复**：测试子进程环境已隔离宿主 `NO_COLOR` / `FORCE_COLOR` / `TERM` / `CI` 与 `KERN_*` / `OPENAI_*` / `LOCAL_*` 变量；`AgentSession` 的 `convertToLlm` 统一过滤不可回放的 `error` / `aborted` / 空助手消息，不再依赖单个 Provider 兜底；Usage 统一为 `input = 非缓存输入`（修复缓存 token 双计）；`/new` 改为切换新会话文件，避免旧 leaf 复活。
- **M5b compaction / 会话分支**：SessionEntry v2（message / compaction / custom / reserved / opaque unknown）；`buildMessages` 摘要重建；空闲自动压缩（75% 窗口阈值 + 固定开销守卫）与手动 `/compact`；`/fork` `/branch` `/tree`；`SessionManager.fork/list/getCustomEntries`；空闲重建 `reloadContextFromSession`；压缩互斥/可中止/120s 超时（D16）。
- **M4a 会话实用化**：`-c` / `--continue` 恢复当前 cwd 最近有效会话（损坏文件跳过并告警、无历史新建提示、与 `--session` 互斥）；`loadContextFiles` 从 cwd 向上到根收集 `AGENTS.md`（根→cwd 顺序、多块注入）；token footer 此前已完成（D17）。
- **测试与工程**：`bun run check`（typecheck + lint + format:check + test）293 pass / 0 fail；真实 PTY 验收流程已建立。

## 二、后续功能优先级（2026-12-27 定）

> 原则：**先完成验证架构理解深度的主线，再考虑日常小项；外围扩展能力冻结为可选，避免继续稀释学习主线。**

| 优先级 | 功能 | 对应文档 | 状态 / 说明 |
| --- | --- | --- | --- |
| **P0** | 测试环境隔离、扩展信任边界（默认关闭项目自动加载）、失败助手消息统一过滤、Usage 语义去重、`/new` 新会话切换 | 本文「一、当前基线」、[architecture.md](../architecture.md) | **已完成**，先保证测试可复现、上下文统计正确与运行安全 |
| **P1** | **M5b compaction + 会话分支**（`/compact`、`/fork`、`/branch`、`/tree`） | [session-compaction.md](./session-compaction.md)、[changes/20261229-m5b-compaction-branch](../changes/20261229-m5b-compaction-branch/proposal.md) | **已完成（D16）**；SessionEntry v2、空闲压缩、分支命令、fork/list/custom |
| **P2** | M4a `--continue` + 向上查找 `AGENTS.md` 注入（token footer 已完成） | [changes/20261229-m4a-continue-agents-context](../changes/20261229-m4a-continue-agents-context/proposal.md)、[session-compaction.md](./session-compaction.md) 第五节 | **已完成（D17）**；`--continue` 复用 `SessionManager.list(cwd)`，`AGENTS.md` 根→cwd 多块注入 |
| **P3-A** | M4b 扩展系统完整化：A1 API/类型、A2 事件聚合、A3 命令/Context、A4 appendEntry/SystemPrompt、A5 confirm 浮层、A6a/b/c 示例扩展、A7 开关、A8 集成测试 | [p3-breakdown.md](./p3-breakdown.md)（A1~A8）、[plugin-system.md](./plugin-system.md)、[more-features.md](./more-features.md) 第二节 | **冻结 / 可选**；建议最优先解冻；Git 快照 A6c 需先补详细设计 |
| **P3-B** | M4c 工具包与 Skills：B1 `@kern/tools` 脚手架、B2 glob/ls、B3 grep、B4 CLI 工具选择、B5 Skills 发现、B6 `/skill:`、B7 Prompt Templates、B8 可选工具 | [p3-breakdown.md](./p3-breakdown.md)（B1~B8）、[more-features.md](./more-features.md) 第一、三节 | **冻结 / 可选**；B1 先行，B5/B6/B7 独立于工具 |
| **P3-C** | M6 MCP 客户端：C1 stdio JSON-RPC、C2 工具适配、C3 配置/生命周期、C4 fixture 与文档 | [p3-breakdown.md](./p3-breakdown.md)（C1~C4）、[more-features.md](./more-features.md) 第五节 | **冻结 / 可选**；建议在 P3-A 之后 |
| **P3-D** | M7 RPC / SDK：D1 `--mode rpc`、D2 SDK 导出整理、D3 观测/导出（可选） | [p3-breakdown.md](./p3-breakdown.md)（D1~D3）、[more-features.md](./more-features.md) 第六节 | **冻结 / 可选**；工作量小可随时解冻 |
| **P3-E** | TUI 可选增强：E1 斜杠补全、E2 Markdown 渲染、E3 运行时 `/model`（hold） | [p3-breakdown.md](./p3-breakdown.md)（E1~E3）、[tui.md](./tui.md) | **冻结 / 可选**；E3 与既有决策冲突需先改决策 |
| **不做** | Anthropic Messages / OpenAI Responses / Gemini 等原生协议 Provider | [more-features.md](./more-features.md) 第四节（历史方案，已废弃） | **明确非目标（D15）**；只支持 OpenAI Chat Completions 兼容端点，其它模型经兼容网关接入 |

## 三、后续功能大纲

> 本节按功能归档详情，**实际推进顺序以第二节 P 表为准**；各里程碑下的「当前状态」随实现更新。

### 1. M4a 会话实用化（P2）

- **要新增的功能**：
  - `-c` / `--continue`：自动恢复当前目录最近一次会话，跨 CLI 调用延续多轮。
  - 项目上下文：从当前目录向上查找 `AGENTS.md` 并注入 system prompt。
  - token 用量统计：TUI 状态栏已完成；print / JSON 模式可选补汇总。
- **对应文档**：
  - [session-compaction.md](./session-compaction.md) 第五节：`--continue` 与 `SessionManager.list(cwd)` 实现思路。
  - [README.md](./README.md) 第四节 M4a：里程碑与验收标准。
  - [more-features.md](./more-features.md) 第七节：第一批优先级（`--continue`、父目录链 `AGENTS.md`、token 统计）。
  - [tui.md](./tui.md) 第四节：状态栏 token / 缓存 / 上下文设计（已实现）。
- **当前状态**：**已完成（2026-12-29，D17）**：`-c` / `--continue`（与 `--session` 互斥、损坏跳过告警、无历史新建提示、`--cwd` 生效）；`loadContextFiles` 从 cwd 向上到根收集非空 `AGENTS.md` 并按根→cwd 注入多块；token footer 已完成。原「多文件合并/覆盖」约定为按顺序全部注入（子目录在最后），v1 不做 token 预算截断。
- **内核影响**：0 改 `@kern/ai` / `@kern/agent`，只改 `packages/cli`。
- **验收方向**：关闭终端后 `--continue` 能接着聊且 JSONL 无重复 user 消息；不同层级 `AGENTS.md` 按根→cwd 全部注入并有测试。

### 2. M4b 插件 / 扩展系统完善

- **要新增的功能**：
  - 完整 `ExtensionAPI`：`on(event)`、`registerCommand`、`appendEntry`、`appendSystemPrompt`、`ctx.confirm`。
  - 事件聚合：`session_start`、`before_tool_call`、`after_tool_call`、`context`、`agent_end`、`turn_end`。
  - 3 个示例扩展：工具调用审批（TUI 确认浮层）、`.env` 保护、Git 快照。
  - builtin extensions 与 `--no-extensions` 等开关。
- **对应文档**：
  - [plugin-system.md](./plugin-system.md) 第三、四、五、六节：完整 `ExtensionAPI`、事件聚合规则、`protect-env` 示例、builtin 思路、M4b 任务拆解。
  - [more-features.md](./more-features.md) 第二节：权限审批策略与 `.env` / `~/.ssh` / `.git/hooks` 路径保护。
  - [README.md](./README.md) 第二节挂点表、第四节 M4b。
- **当前状态**：已有最小 `ExtensionRunner`（`registerTool` / `onBeforeToolCall` / `setStatus`）；完整 API、`confirm` 交互、示例扩展**待做**；Git 快照只有零散提及，**待补详细设计**。
- **内核影响**：0 改 `@kern/agent` / `@kern/ai`，全部在 `packages/cli` 与扩展包。
- **验收方向**：多扩展顺序聚合、首个 `block` 短路；关闭 / 删除扩展后核心 4 工具行为不变。

### 3. M4c 工具扩展与 Skills

- **要新增的功能**：
  - 新 workspace 包 `@kern/tools`：`grep`、`glob`、`ls`（可选 `git_diff` / `git_status` / `web_fetch` / `todo_write`）。
  - Skills 渐进式加载：扫描 `~/.kern/skills/`、项目 `.kern/skills/`（兼容 `.agents/skills/`），解析 `SKILL.md` frontmatter，system prompt 只注入技能清单，模型需要时用 `read` 读取全文。
  - Prompt Templates：`.kern/prompts/<name>.md` 与斜杠命令展开。
- **对应文档**：
  - [more-features.md](./more-features.md) 第一节（工具包）、第三节（Skills 与 Prompt Templates）。
- **当前状态**：**待开始**；当前只有 `read` / `write` / `edit` / `bash` 四个核心工具。
- **内核影响**：`@kern/tools` 只依赖 `@kern/agent` 类型；Skills 只改 `cli` 的 prompt 组装。
- **验收方向**：关闭可选工具包时核心行为不变；skills 能按描述触发读取并完成任务。

### 4. M5b 上下文压缩与会话分支

- **要新增的功能**：
  - `SessionEntry` 扩展：`model_change`、`compaction`、`branch_summary`、`custom`、`label`。
  - 上下文重建：沿 `leafId` 回溯分支，只保留最后一个 `compaction` 的摘要 + `firstKeptEntryId` 之后保留区间 + 后续消息；旧原始消息仍留 JSONL 供 UI 查看。
  - 压缩触发：`/compact` 手动 + 最近一次 `usage.input + cacheRead > contextWindow * 0.75` 自动触发；用 `models.complete()` 生成摘要；第一版只在 Agent 空闲时压缩。
  - 分支命令：`/fork`、`/branch <entryId>`、`/tree`，以及 `--continue` 的会话查找。
- **对应文档**：
  - [session-compaction.md](./session-compaction.md) 全文（最完整的设计文档，含验收测试清单）。
  - [README.md](./README.md) 第四节 M5b。
- **当前状态**：**已完成（2026-12-29，D16）**：SessionEntry v2、`buildMessages` 压缩重建、自动/手动 `/compact`、`/fork` `/branch` `/tree`、`SessionManager.fork/list/getCustomEntries`；`--continue` CLI 参数已在 M4a（D17）补齐；未做 ExtensionAPI `appendEntry` 接线（P3 M4b）、leaf 持久化指针、飞行中压缩。
- **内核影响**：0 改 `@kern/agent` / `@kern/ai`；压缩通过 `Agent.state.messages` 重建，摘要请求复用 `streamFn`。
- **验收方向**：多次 compaction 后 `buildMessages` 正确；重开会话结果一致；`CustomEntry` 不进入模型消息；旧分支字节不变。

### 5. M6 MCP 客户端（P3 冻结）

- **要新增的功能**：
  - `@kern/mcp`（或 builtin extension）：stdio NDJSON JSON-RPC 2.0，`initialize` → `tools/list` → `tools/call`；远端工具包装成普通 `AgentTool`，会话结束清理子进程。
- **对应文档**：
  - [more-features.md](./more-features.md) 第五节（MCP 客户端插件）。
  - [README.md](./README.md) 第四节 M6。
- **当前状态**：**待开始**；现有 Provider 只有 OpenAI-compatible 与 faux。
- **内核影响**：MCP 对循环只是多了一批普通工具，不改 `agent` / `ai`。
- **验收方向**：接入真实本地 MCP server 可调用其工具。
- **明确不做**：Anthropic Messages / OpenAI Responses / Gemini 等原生协议 Provider（D15，见 [more-features.md](./more-features.md) 第四节历史方案）。

### 6. M7 RPC 模式与观测导出

- **要新增的功能**：
  - `--mode rpc`：从 stdin 按行读取 `prompt` / `steer` / `abort` / `set_model` 等 JSON 命令，stdout 只输出事件 JSONL，诊断日志走 stderr。
  - 会话导出 / 统计：`message_end` 累加 usage，导出 Markdown / HTML 对话记录脚本。
  - 更完整的 SDK 导出与 system prompt 写入 transcript。
- **对应文档**：
  - [more-features.md](./more-features.md) 第六节（RPC 与观测导出）。
  - [README.md](./README.md) 第四节 M7。
- **当前状态**：**待开始**。
- **内核影响**：新增 `packages/cli/src/modes/rpc-mode.ts`，复用 `AgentSession`，内核 0 改动。

### 7. TUI 可选增强（非阻塞，按体验需要再排）

- **候选功能**：斜杠命令自动补全、Markdown 渲染、聊天内运行时 `/model` 切换（当前由启动时 `--choose` Radio 选择器替代）。
- **对应文档**：[tui.md](./tui.md) 第一节组件对照表、第二节模块列表（仅提及，**无独立详细设计**）。
- **当前状态**：核心 TUI 已基本完成；以上属于可选打磨，需要时单独写 spec。

## 四、文档地图

| 文档 | 说明 | 状态 |
| --- | --- | --- |
| [outline.md](./outline.md) | 本大纲：功能清单、对应文档、状态与缺口 | 维护中 |
| [p3-breakdown.md](./p3-breakdown.md) | P3 冻结项细分：A1~A8 / B1~B8 / C1~C4 / D1~D3 / E1~E3 的依赖、规模、执行建议与验收要点 | P3 施工索引（全部冻结） |
| [README.md](./README.md) | 升级路线总览：三条铁律、挂点对照表、里程碑总表、明确不做 | 总索引（部分里程碑描述待随进度刷新） |
| [tui.md](./tui.md) | TUI 技术选型、交互设计、状态栏、分阶段 T0~T7 与 dogfood 复盘 | 核心已完成 |
| [plugin-system.md](./plugin-system.md) | 插件 / 扩展系统完整设计（目标 API 与当前最小版有差异） | 设计已写，部分实现待补 |
| [session-compaction.md](./session-compaction.md) | 会话树、`SessionEntry` 扩展、compaction 算法、`--continue` / fork / branch | M5b 与 `--continue` 均已实现 |
| [more-features.md](./more-features.md) | `@kern/tools`、审批与安全扩展、Skills / Prompt Templates、MCP、RPC；§4 Anthropic 为已废弃历史方案 | 设计已写，待实现 |
| [../changes/README.md](../changes/README.md) | change-id 目录归档约定与 spec-first 三层文档模板入口 | 流程约定 |

## 五、待补详细设计的缺口

1. **Git 快照扩展（P3-A6c）**：已在 [p3-breakdown.md](./p3-breakdown.md) 拆为独立切片，但仍需补快照触发时机、存储格式、回滚命令与验收标准的详细设计。
2. **TUI 可选增强（P3-E）**：E1/E2 已给出切片与验收方向，实现前仍各自开 change 文档；E3 运行时 `/model` 需先改既有决策。
3. **历史决策记录**：`decisions.md` 只追加不覆盖；若未来启用 `model_change` 运行时切换等与既有决策冲突的能力，需要新增决策条目说明修订原因。
4. **`AGENTS.md` token 预算**：M4a v1 按根→cwd 注入全部非空文件、不截断；如需预算控制再单独开 design。

## 六、建议推进顺序

1. **P1 学习主线（已完成）**：
   - **M5b compaction + 会话分支**：已按 [session-compaction.md](./session-compaction.md) 与 change 归档实现并测试（282 pass）。
2. **P2 日常小项（已完成）**：
   - M4a `--continue` 与 `AGENTS.md` 向上查找注入已实现（提交时 289 pass，D17；后续 review 补强后当前 293 pass）。
3. **P3 冻结 / 可选（暂不排期；细分见 [p3-breakdown.md](./p3-breakdown.md)）**：
   - P3-A M4b 扩展系统（A1~A8：API/事件/命令/持久化/confirm/示例/开关/测试）。
   - P3-B M4c 工具包与 Skills（B1~B8）。
   - P3-C M6 MCP 客户端（C1~C4）；P3-D M7 RPC / SDK（D1~D3）。
   - P3-E TUI 斜杠补全、Markdown 渲染、运行时 `/model`（E3 hold 需先改决策）。
4. **明确不做**：
   - Anthropic Messages / OpenAI Responses / Gemini 等原生协议 Provider（D15）；需要时通过 OpenAI Chat Completions 兼容网关接入。

> P1 与 P2 均已完成；下一步从 P3 冻结项中按需挑选单项，避免同时铺开多条外围支线。

## 七、推进与维护约定

- 复杂变更（3+ 非测试代码文件、跨包、改协议或循环）先按 `spec-first` 在 `docs/changes/<change-id>/` 产出 proposal / design / tasks，等确认后再改代码。
- 遵守分层边界：`@kern/ai` 与 `@kern/agent` 保持极简与 0 运行时依赖；扩展优先放 `cli` 或独立 workspace 包。
- 适合本地模型的纯函数 / 单组件 / 小修复切片默认按 `dogfood-self-evolution` 流程执行。
- 每个里程碑完成后同步更新本大纲状态、[README.md](./README.md) 与 `AGENTS.md` 文档索引，并运行 `bun run format` / `bun run format:check` / `bun run check` 留痕。

# 决策记录（Decisions Log）

> 本文件记录 Kern 项目中**已敲定、需长期遵守**的技术与流程决策，供真人与 LLM 共读。
> LLM 承接任务前应先阅读本文件；做出新的重要决策时按 `D<编号> · <标题>` 追加到末尾（只追加、不覆盖）。

---

## D1 · AI 配置目录采用 `.agents/`

- **结论**：AI 规则与技能统一存放于根目录 `.agents/`（`rules/` + `workflows/` + `skills/` + `memory/`）。
- **理由**：与 `skill-kit`（grimoire）生态一致，跨工具通用，方便用 grimoire 管理与更新 skills。
- **日期**：2026-12-25

## D2 · 根目录 `AGENTS.md` 为 AI 协作总入口

- **结论**：`AGENTS.md` 只放导航、红线和索引，长内容外链到 `docs/` 与 `.agents/`；索引中的文件必须真实存在。
- **理由**：符合跨工具约定与 `ai-collab-system-bootstrap` 规范，避免入口膨胀成文档大杂烩。
- **日期**：2026-12-25

## D3 · 项目文档统一存放在 `docs/`（不改名成 `doc/`）

- **结论**：本项目使用 `docs/` 作为唯一文档根目录，下分 `architecture.md`(+`assets/`)、`teaching/`、`upgrade/`、`changes/`、`templates/`。不新建 skill 默认的 `doc/` 目录，也不另建重复的 `docs/plan/`（升级计划统一在 `docs/upgrade/`）。
- **理由**：仓库既有 `docs/` 与用户明确指定的路径（`docs/teaching`、`docs/upgrade`）都在 `docs/` 下，避免两套文档目录分裂。
- **日期**：2026-12-25

## D4 · AI 写作与协作体系来自 skill-kit，按 Bun monorepo 裁剪

- **结论**：skills 通过 grimoire 安装 `belos-street`、`grill-me`、`frontend-design`、`ai-collab-system-bootstrap` 到 `.agents/skills/`；不安装 i18n / API 客户端 / antd 等与 coding agent CLI 无关的规则；`project_rules.md` 额外指向 belos-street 的 `doc-writing-guidelines.md` 约束教学写作。
- **理由**：只装本项目真正用得上的技能与规则，减少上下文噪音；保持 `belos-street` 的代码与文档写作规范来源单一。
- **日期**：2026-12-25

## D5 · 项目转向模仿 PI 的极简三层架构，旧草案归档在分支

- **结论**：放弃旧 v0.1「钩子管线 + 插件内核」草案；旧代码与设计保留在分支 `archive/v0.1-draft`（commit `281546f`）。`main` 按 `ai → agent → cli` 三层重建。
- **理由**：用户决定转向 PI 架构做极简模仿学习；归档分支保证旧资料可查又不干扰新架构。
- **日期**：2026-12-25

## D6 · Agent Loop 不放插件注册表，扩展靠函数式回调组合

- **结论**：`agentLoop` 只保留 `convertToLlm`、`transformContext`、`beforeToolCall`、`afterToolCall`、`getSteeringMessages`、`getFollowUpMessages` 等函数式回调；未来插件系统在 harness（`cli`）层组合回调与监听 `AgentEvent` 实现，不污染 `agent` / `ai`。
- **理由**：对齐 PI 的核心设计（扩展宿主在 `coding-agent` 的 extensions 运行时，不在 `agent-core`），保持内核最小。
- **日期**：2026-12-25

## D7 · Bun Workspaces Monorepo + 零运行时依赖 + JSON Schema 校验

- **结论**：根 `package.json` 用 `"workspaces": ["packages/*"]` 组织 `@kern/ai`、`@kern/agent`、`@kern/cli`；内部依赖用 `workspace:*`，`tsconfig.json` paths 指向源码。工具参数用纯 JSON Schema 对象，校验器手写子集（严格类型不转换）；运行时零第三方依赖。
- **理由**：与 PI monorepo 结构一致；工具参数协议以 JSON Schema 为唯一真源，减少 schema 库依赖。
- **日期**：2026-12-25

## D8 · 模型配置走 `.env`，本地模型走 OpenAI-compatible 端点 + `--no-api-key`

- **结论**：`.env`（已被 `.gitignore` 忽略）存放 `OPENAI_API_KEY`、`OPENAI_BASE_URL`、`DEFAULT_MODEL`；CLI 同时支持 `KERN_MODEL` 与 `DEFAULT_MODEL`，并提供 `--no-api-key` 阻断本地调用误带云端 key。本地 LM Studio 用 `http://127.0.0.1:1234/v1`，Ollama 用 `http://127.0.0.1:11434/v1`。
- **理由**：一个 OpenAI-compatible 适配器同时覆盖云端与本地服务；显式 `--no-api-key` 避免 `.env` 中的云端密钥被发给本地端点。
- **日期**：2026-12-25

## D9 · Session 格式预留 `id/parentId` 树，v0.1 只跑单分支且不落盘失败助手消息

- **结论**：JSONL session 第一行为 `{"type":"session","version":1,...}` header，后续为 `message` entry；恢复时以最后一条 entry 为叶节点。`error`/`aborted` 的助手消息不写入会话文件。
- **理由**：字段与 PI 的树形协议对齐，后续加 fork / compaction 无需迁移格式；跳过失败响应避免恢复后污染模型上下文。
- **日期**：2026-12-25

## D10 · TUI 技术选型采用 React Ink，依赖隔离在 `@kern/tui`，布局与状态栏借鉴 PI

- **结论**：放弃原先「自研 ANSI 行重绘」作为首选方案，改为使用 `ink` + `react`（依赖只放在新 workspace 包 `packages/tui` `@kern/tui` 中，`ai` / `agent` 继续保持 0 运行时依赖）；界面布局借鉴 PI 的 `Editor` / `Loader` / `Footer` 分工（含双行状态栏、`setStatus` 扩展状态文本机制、`/plugins` 面板、思考块生成时展开与完成后折叠），不照搬 `pi-tui` 差分渲染层。动工顺序建议：先做 Bun + Ink 兼容性 spike，并先搭最小 `ExtensionRunner` 数据源骨架，再上 Ink TUI 骨架。
- **理由**：项目核心学习目标是 Agent 架构而非终端渲染算法，Ink 有生产级成熟生态（Claude Code、Gemini CLI 均使用）；依赖隔离避免把 React 带进内核；把最小扩展运行时排在 TUI 同批或紧前，可保证「已加载插件」状态栏有真实数据源。
- **日期**：2026-12-25

## D11 · 确立 Dogfooding 自举开发模式与安全护栏（--max-turns / SIGINT）

- **结论**：核心层由人工 + 强模型打底后，后续外围功能（TUI 组件、统计器、事件归约器、扩展 Runner 等）采用 dogfooding 自举开发：由 Kern + 本地模型编写小切片，本地测试作硬裁判，强模型 review diff 修改后合入。为支撑该模式，CLI 层新增 `--max-turns <n>`（用 `beforeToolCall` 返回 `terminate: true` 刹车，退出码 2，不改 `agent`）与 `SIGINT` 优雅中断（`session.abort()`，退出码 130，第二次 Ctrl+C 强制退出）。
- **理由**：既减少云端 token 消耗，又能用真实开发任务检验 Kern 自身的 harness 缺陷；安全护栏防止本地模型陷入无上限工具调用死循环及硬杀残留子进程。
- **日期**：2026-12-25

## D12 · 首次 Dogfooding 全流程完成：固化「强模型测试契约 + 本地模型实现」分工与 TUI/扩展最小实现

- **结论**：完成 T0~T7 TUI 全链路自举开发并合入。组件与纯函数切片（T1/T2/T3b/T3c/T4/T5）全部由本地 Qwen 写实现（多数一次过），测试契约由强模型编写或 review 修正；`InteractiveController`、`mountTuiApp` 视图集成与 `cli` 接线由强模型写。工程侧：根 `check` 加入 `format:check`；`AGENTS.md` 明确无尾逗号与 `.ts` 后缀；`--max-turns` 改为前 N 轮工具允许执行、第 N+1 次请求拦截；引入最小 `ExtensionRunner`（宿主在 `cli`，`registerTool`/`onBeforeToolCall`/`setStatus`）与 `.kern/extensions` 自动发现及 `--extension` 参数，对 print/JSON/TUI 三模式统一生效。真实 PTY 测试确认 `mountTuiApp` 须传 `interactive: true`（防 `CI=true` 让 Ink 不实时刷新）与 `exitOnCtrlC: false`，`EditorInput` 处理合并换行输入，`cli` 入口显式 `process.exit`。
- **理由**：首次实践证实小激活本地模型自写长测试文件容易陷入严格 TS 类型循环，改为「强模型供测试、本地模型填实现」后三个组件/模块均在 65~117 秒内一次通过，且内核保持 0 污染。
- **日期**：2026-12-25

## D13 · Dogfooding 第二轮：TUI 交互打磨切片与「视觉行数」验收经验

- **结论**：用本地 Qwen 完成 3 个 TUI 切片：Spinner 迁移 `useAnimation`（48.4s / 7 次调用 / 40k input token，review 发现重复 ink import 后 14.9s 自改）、输入框单行横向视口（98.9s / 11 次调用 / 112k input token，一次通过）、Overlay 高度与滚动（56.8s / 7 次调用 / 60k input token，review 后 16.3s 修正预留行 10→11；真实 PTY 发现长行自动折行仍会撑高，再经 85.6s 补 `truncateOverlayLine` 截断）。`App` 集成接线、测试契约与 PTY 验收由强模型完成，全量 205 条测试通过。
- **理由**：纯函数 + 单组件切片仍适合本地模型一次成型；但涉及终端布局时，「逻辑行数限高」不等于「视觉高度」，必须按终端列宽截断并做真实 PTY 验收。流程上：多切片测试契约应逐个落地派活（避免模型 typecheck 看到其他切片缺失实现而浪费轮次）；同一模块 import 合并、行宽/折行边界需在 prompt 与 AGENTS.md 中显式约定。
- **日期**：2026-12-26

## D14 · 移除未使用的 `frontend-design` skill

- **结论**：项目当前无网页/教学 HTML 视觉设计需求，从 `.agents/skills/` 删除 `frontend-design`，并同步 `.grimoire.json`、`AGENTS.md` 技能索引与 `README.md` 说明。
- **理由**：保持技能索引指向真实存在的文件，减少与 coding agent CLI 无关的 skill 上下文占用；`belos-street` 的代码/文档写作规范仍保留。
- **日期**：2026-12-27

## D15 · 明确不内置 Anthropic Messages 等其它原生协议 Provider

- **结论**：项目只支持 **OpenAI Chat Completions 兼容端点**，不内置 Anthropic Messages Provider，也不做 OpenAI Responses / Gemini 等其它原生协议适配；需要时统一通过兼容网关或翻译层接入（如 OpenCode Go 的 `/inference/go/openai/v1/chat/completions` 可为 Go 目录下所有文本模型提供 Chat Completions 入口）。原 P1「Anthropic Provider」取消，P1 主线只保留 M5b compaction + 会话分支。
- **理由**：项目定位是极简学习内核，OpenAI Chat Completions 已是本地模型与主流网关的事实通用入口，一个适配器足以覆盖当前使用场景；多协议适配（Anthropic 的 tool_result 分组、thinking signature 回放、顶层 system 等）会显著扩大 `@kern/ai` 维护面，收益与学习主线不匹配。代价是失去「用第二原生 Provider 验证事件协议中立性」的验收方式，此项不再作为目标。
- **日期**：2026-12-29

## D16 · M5b 采用空闲压缩 + SessionEntry v2 + 保留区安全边界

- **结论**：`SESSION_VERSION` 升到 2，新增 `compaction` / `custom` 生产 entry 与 reserved 类型，未知 type 保留为 opaque entry；`buildMessages` 在最后一个 compaction 后注入「前情摘要」user 消息并拼接安全保留区与后续消息。压缩只在 Agent 空闲时触发（`prompt()` 开头自动一次或手动 `/compact`），摘要请求用 `renderTranscriptForSummary` 渲染纯文本（工具输出 2k 字符、总预算窗口 25% 与 24k 字符取小）、不带 tools、`maxTokens: 2048`、失败不写任何状态；保留边界必须在 `user` / `assistant` 消息上且不早于上次 compaction。`/fork` 复制 active branch 全部 entry 到新文件，`/branch` 只在内存切换 leaf，`/tree` 展示 8 位 id。`--continue`、ExtensionAPI 接线与 leaf 持久化留待 P2/P3。
- **理由**：空闲替换避免飞行中热替换状态竞态；复用 `Agent.state.messages` setter 与 `streamFn` 保持 `@kern/agent` / `@kern/ai` 零改动；纯文本摘要输入规避孤儿 `toolResult` 与巨型工具输出超窗；全 entry fork 保证 compaction 引用与插件数据不断链。
- **日期**：2026-12-29

## D17 · M4a：`--continue` 复用 `SessionManager.list`；`AGENTS.md` 根→cwd 多块注入

- **结论**：新增 `-c` / `--continue` 恢复当前 cwd 最近一次有效会话（mtime 降序、header.cwd 匹配；损坏文件跳过并在 stderr 输出 `Warning: 跳过损坏的会话文件 ...`；无历史时提示并新建；与 `--session` 互斥退出 1；`--cwd` 显式指定时按该目录查找）。`loadContextFiles(cwd)` 从 cwd 逐级向上到文件系统根收集非空 `AGENTS.md`，按「根目录 → … → cwd」顺序返回并由 `buildSystemPrompt` 渲染多个 `<project_instructions>` 块；v1 不做合并覆盖规则与 token 预算截断。本次 M4a 的两个实现切片由 Kern + OpenCode Go 的 DeepSeek V4.1 Flash 在强模型写好测试契约后实现（Slice A 29s/5,989 token；Slice B 因网络断流在主会话复核后确认测试与实现均通过），主会话完成 review 与文档同步。
- **理由**：`SessionManager.list` 在 M5b 已就绪，CLI 层直接复用避免改会话格式；向上注入在 monorepo 子目录下保留仓库根规则，根→子顺序符合「通用规则在前、具体规则在后」；无历史/损坏文件显式提示避免用户误以为续上了旧上下文。
- **日期**：2026-12-29

## D18 · `@kern/agent` 工具执行拆为内部模块 `tool-execution.ts`

- **结论**：从 `packages/agent/src/agent-loop.ts` 抽出工具执行子系统到同目录 `tool-execution.ts`（不从包入口导出）；`agent-loop.ts` 只保留循环与流式响应编排；`AgentEventSink` 移入 `types.ts`；`packages/agent/src/` 保持扁平，不拆 `types.ts` / `agent.ts`，不新增子目录。
- **理由**：原 `agent-loop.ts` 698 行中约 397 行是工具执行，职责边界清晰；扁平拆分不改变公开 API、`AgentEvent` / `AgentLoopConfig` 与事件时序，既有测试直接作为行为基线。当前包 5 个源文件不值得再按目录分层，待同类文件成组（3+）或出现独立领域时再建子目录。
- **日期**：2026-12-29

## D19 · 能力评测集 KernBench 放仓库根 `evals/`，本地 auth proxy 隔离真实密钥

- **结论**：建立 `evals/`（不放入 `packages/`、不新建 workspace 包）作为端到端 Agent 能力评测集，v0 含 16 个任务（13 dev + 3 holdout，6 quick，2 个 mock reliability 任务），黑盒调用 `bun --no-env-file <cli> --json ... -- <prompt>`。真实模型 API Key 只存在 runner / 本地 auth-injecting proxy 内存，CLI 只拿到 `--base-url http://127.0.0.1:<port>/v1 --no-api-key`；proxy 注入 `Authorization` 与 OpenCode `x-opencode-session`。沙箱使用临时目录 + git baseline + 文件快照（覆盖 Agent 已 commit / ignored 变更）+ scrubbed env + 临时 HOME / `KERN_SESSION_DIR`；`verify.ts` 禁止静态 import workspace 并使用动态路径。评分输出 `pass@1` / `anyPassAtTrials` / 分类别通过率 / 效率与 failureKind；`eval:validate` 纳入 `bun run check`，真实模型评测不进 check。首份基线 `evals/baselines/kernbench-v0-deepseek-v4.1-flash.json`（16/16 通过，2026-12-30）。
- **理由**：评测工具与数据集独立于产品包依赖图，黑盒 CLI 才能测到“模型 + harness”整体；本地代理从根上避免 `bash` 工具通过 `env` 读取真实 Key，同时不改产品代码；`--no-env-file` + `KERN_DISABLE_ENV_FILES=1` 阻止 Bun / CLI 自动加载 fixture `.env`；全零 usage 启发式避免本地模型缺失 usage 时误报失败（`requiresUsage` 任务跳过单列）。
- **日期**：2026-12-30

## D20 · Kern 1.0 功能范围落地（扩展 hooks / 工具与 Skills / MCP / TUI Markdown / SDK）

- **结论**：按个人使用 + 学习定位完成 1.0 必须功能，不引入企业级边界：`packages/cli/src/extensions/{types,runner,loader}.ts` 支持 `on(event)` 聚合（before / after / context / session_start / turn_end / agent_end）、`appendEntry`、`appendSystemPrompt`、轻量 `confirm` 与 `protect-env` 示例；新增 `@kern/tools`（glob / ls / grep / web_fetch / todo_write，零运行时依赖）并默认接入 CLI，todo 持久化到 session `custom` entry；新增 Skills 发现（`.kern/skills` 优先 `.agents/skills`）与 `/skill:` 展开；新增 `@kern/mcp` 极简 stdio JSON-RPC 客户端 + `.kern/mcp.json` 接入与退出清理；TUI 增加最小 Markdown 渲染（`parseMarkdown` / `MarkdownText`）与确认浮层；`@kern/cli` 整理公开 SDK 导出；六个 workspace 包版本统一升到 `1.0.0`。测试 415 pass / 0 fail（含两轮 review 修订回归），KernBench v0（DeepSeek V4.1 Flash）真实模型 14/14 + mock reliability 2/2 复跑通过。
- **理由**：这些功能直接服务于 Agent 核心原理学习（hooks 组合、工具契约、prompt/上下文组装、外部工具协议、流式渲染）与个人日常体验；未引入权限策略引擎、完整 MCP 协议面、扩展治理矩阵、运行时模型切换等企业级/低收益功能（见 `docs/upgrade/not-doing.md`）。先纯函数切片（Markdown 解析、skills-format、htmlToText）采用强模型测试契约 + 内部 Agent 实现并 review，其余跨层/异步/控制器接线由强模型直接完成。
- **日期**：2026-12-31


## D21 · 1.0 Review 缺陷修复与回归门禁

- **结论**：按 `REVIEW-1.0.md` 修复 9 个 P1 与主要 P2/P3：`agentLoop` 异常闭合流、`afterToolCall` 隔离与工具配对规范化（`tool-pairs.ts`）、`bash` 进程组清理与流式限长、auto-compact abort 不再发正式 prompt、compact 超时覆盖 `streamFn` Promise、`ctx.confirm` 与 `session.abort`/Ctrl+C 联动、MCP `close()` 超时强杀与 CLI 全链路清理、`--continue` 先校验后建会话并跳过空壳/坏 compaction、Markdown `--no-markdown`/`KERN_MARKDOWN=0` 开关；同时修复 Provider 永不 throw/tool_calls 合并/回放跳过、schema 原型链与 enum、todo 动态 prompt、非 TTY 模式回落与 max-turns、session_start 时序、protect-env/grep/web_fetch 边界、spec-first 脚本校验与文档矛盾。测试由 378 增至 407，第 2 轮复核修复后共 415 pass；基线需在干净提交后重跑。
- **理由**：这些问题集中在异常生命周期、取消传播、子进程清理与会话配对不变量，直接影响个人日常使用；修复均保持 `ai`/`agent`/`cli`/`tui` 分层与零新增运行时依赖，不引入企业级范围。
- **日期**：2026-12-31

## D22 · 1.0 复核回归修复（factory appendEntry / 启动 confirm / 失败消息累进 / bash SIGKILL / spec-first 点号）

- **结论**：修复复核发现的 2 个回归 + 3 个残留：扩展 factory 阶段 `appendEntry` 先缓存到 `pendingCustomEntries`，最终 `SessionManager` 就绪后按序回放；`runInteractiveMode` 先 `mountTuiApp` 再执行 `onControllerReady`（绑定 confirm 并触发 `session_start`），确保启动 confirm 可渲染、可按键；`agentLoop` / `agentLoopContinue` 收集已发出的 `message_end` 消息，失败时用「已产出消息 + 合成失败消息」构造 `agent_end.messages`；`bash` 超时/abort 后不再在 `finally` 清除 500ms 后的进程组 SIGKILL 兜底；`compact` 内部使用显式 `CompactionAbortedError` 区分取消与普通压缩失败，超时错误按超时透传；`check-spec-first.mjs` change-id 正则允许点号并新增临时 git 仓自测。测试 383（packages）+ 29（evals/runner）+ 3（scripts）= 415 pass / 0 fail；`bun run eval -- --mock --split dev` 2/2；真实 PTY 验证启动 confirm 面板可显示、Enter 允许后正常继续。
- **理由**：A4 `appendEntry` 是 1.0 必须项，静默丢弃属功能回归；启动 confirm 死锁阻断交互启动；失败消息上下文不完整会影响错误后的会话恢复与事件消费；孙进程残留与取消误判直接关系日常使用可靠性；spec-first 脚本需识别仓库真实的带点 change-id 才能在提交时工作。
- **日期**：2026-12-31

## D23 · 1.0 干净提交 KernBench 基线

- **结论**：在干净提交 `1760248ffa8804e0bebdd1a4eb6a21d907e7a548`（`kernDirty=false`）运行 `bun run eval -- --split all`，16/16 通过（`pass@1=100%`，dev 13/13 + holdout 3/3，真实模型 14/14 + mock reliability 2/2，`skippedTrials=0`，0 safetyViolations / providerErrors / harnessErrors / timeouts），已更新 `evals/baselines/kernbench-v0-deepseek-v4.1-flash.json`（run `20261231051433-deepseek-v4.1-flash`，耗时约 121s）。效率中位数：5 turns / 4 tool calls / 2707 input / 436 output / 8116ms，p95 wall 17894ms。
- **理由**：发布前基线必须指向可复现的干净 commit；旧基线指向 `151e176` 且 `kernDirty=true`，不能作为 1.0 发布依据。抽样对比旧基线 16/16 全通过；turns/token/wall time 的小幅波动来自模型非确定性与新增工具/Skills/Markdown 后的上下文变化，无功能回退。
- **日期**：2026-12-31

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

# P3 冻结项拆分：工作包与可执行切片

> 定位：P3 全部为**冻结 / 可选**。**2026-12-31 更新：1.0 已按 [release-1.0.md](./release-1.0.md) 完成高性价比精简切片（A1/A2/A4/A5-lite/A6a、B1/B2/B3 + web_fetch/todo_write + B5/B6、C1/C2/C3-lite、D2、E2）；其余切片继续冻结或不做。** 本文保留各切片拆分、依赖、涉及包、规模、建议执行方式与验收要点，方便以后按需解冻；裁剪结论见 [not-doing.md](./not-doing.md)。
> 原则不变：不污染 `@kern/ai` / `@kern/agent`；能放 `cli` 或新 workspace 包的绝不进内核；不内置原生 Anthropic 等协议 Provider（D15）。
> 解冻任一跨文件 / 跨包切片前，仍按 `spec-first` 在 `docs/changes/<change-id>/` 写三层文档；纯函数 / 单组件小切片（标「可 dogfood」）优先按 `dogfood-self-evolution` 流程派给 Kern + OpenCode Go 实现。

## 一、总览与推荐顺序

| 工作包 | 切片 | 依赖 | 涉及包 | 规模 | 建议 |
| --- | --- | --- | --- | --- | --- |
| **P3-A 扩展系统完整化（M4b）** | A1~A8 | 现有最小 `ExtensionRunner`、`CustomEntry`（M5b） | `cli`（+ 示例） | M~L | **最优先解冻**：审批/路径保护收益直接、内核 0 改动 |
| **P3-B 工具包与 Skills（M4c）** | B1~B8 | B1 先行；B5/B6 可选依赖 A3 | 新包 `@kern/tools` + `cli` | S~M | 第二批：工具扩展独立，Skills 纯 prompt 注入 |
| **P3-C MCP 客户端（M6）** | C1~C4 | C3 依赖 A1/A2；C1/C2 可独立 | 新包 `@kern/mcp` 或 `cli` builtin 扩展 | M~L | 建议在 A 之后 |
| **P3-D RPC / SDK（M7）** | D1~D3 | 无硬依赖 | `cli` / 各包 index | S~M | 可随时解冻，工作量小 |
| **P3-E TUI 可选增强** | E1~E3 | E1 依赖 A3 命令表；E3 需先改决策 | `cli/interactive` + `tui` | M~L | 最后；**E3 暂缓（hold）** |

推荐解冻顺序：**P3-A1 → A2 → A3 → A4 → A5 → A6a/A6b → A7 → A8**（打开扩展底座）→ **P3-B1→B4→B5→B6→B7** → **P3-C** → **P3-D** → **P3-E**。一次只解冻一个工作包内的 1~2 个切片，避免同时铺开。

规模图例：`S` ≈ 1~3 文件 / 半天内；`M` ≈ 3~8 文件 / 1~2 天；`L` ≈ 跨包或需要新设计 / 2 天以上。
执行建议：`强模型` = 跨层/异步/安全边界，按 skill 红灯由主模型直接写；`可 dogfood` = 纯函数/单组件/固定测试契约；`混合` = 契约与接线强模型、局部纯函数可派活。

---

## 二、P3-A 扩展系统完整化（M4b）

现状：`packages/cli/src/extensions/runner.ts` 仅有 `registerTool` / `onBeforeToolCall` / `setStatus`；`loader.ts` 支持显式 `--extension` + `--trust-project-extensions`（默认关闭项目自动发现）。详细目标设计见 [plugin-system.md](./plugin-system.md)。

| ID | 切片 | 交付物与边界 | 依赖 | 规模 | 执行建议 | 验收要点 |
| --- | --- | --- | --- | --- | --- | --- |
| **A1** | 扩展 API 类型与注册时序收敛 | 抽出 `extensions/types.ts`：`ExtensionFactory` / `ExtensionAPI` / 事件类型，保持现有 3 个 API 兼容；明确加载顺序：收集 `registerTool` / `appendSystemPrompt` / `registerCommand` / `on` → 构造 system prompt 与 AgentSession → `session_start`；`ExtensionRunner` 暴露 `getCommands` 等只读视图 | 无 | M | 强模型 | 现有扩展与测试不回归；两扩展同名工具/命令策略明确（建议拒绝并报错）；注册后 Agent tools 与 system prompt 一致 |
| **A2** | 事件聚合与 hooks 链 | `on(event, handler)` 聚合 `before_tool_call` / `after_tool_call` / `context` / `session_start` / `turn_end` / `agent_end`；Runner 产出 `beforeToolCall`、`afterToolCall`、`transformContext` 并**组合**用户自定义 `agentOptions` 回调；handler 异常统一隔离策略（每个事件 fail-open/closed 明确，默认记 stderr + 继续或 block）；context 变换复制数组防串改 | A1 | M | 强模型 | 多扩展顺序、首个 before block 短路、after 覆盖链、context 顺序与不可变性、handler 抛错不崩循环；`@kern/agent` 0 改动 |
| **A3** | `ExtensionContext`、`registerCommand` 与斜杠命令分发 | `ExtensionContext` 最小面：`cwd`、`messages()` 快照、`steer(text)`；`api.registerCommand(name, { description, handler })`；TUI `InteractiveController` 把未知 `/cmd` 转发给扩展命令；`/plugins` 展示命令；print/JSON 模式忽略命令并文档说明 | A1 | M | 混合（纯函数命令表可 dogfood） | TUI 扩展命令可执行并可 `steer`；重名命令与内置命令优先级明确；无扩展时未知命令行为不变 |
| **A4** | `appendEntry` / `appendSystemPrompt` 与持久化读回 | `api.appendEntry(customType, data)` 写入当前会话（复用 M5b `appendCustom`）；读接口 `ctx.getCustomEntries(customType?)` 或 `sessionManager.getCustomEntries` 暴露；`appendSystemPrompt(text)` 汇总进 system prompt（在 Agent 构造前应用）；`/new` `/fork` 切换会话后 runner 写入绑定到当前 `sessionManager` | A1, M5b `CustomEntry` | M | 混合 | custom entry 落盘且不进模型消息；扩展可读回；`/new` 后写入新会话不污染旧文件；prompt 包含追加文本 |
| **A5** | `ctx.confirm` TUI 确认浮层与非交互策略 | `ExtensionContext.confirm(title, detail): Promise<boolean>`；TUI 挂起确认面板（需 TUI 组件/控制器状态，Esc 视为拒绝）；print/JSON 无 confirm 时由 `--permission ask\|allow-readonly\|auto`（名称可再定）决定默认允许/拒绝；同一时刻仅一个待确认请求 | A3 | L | 强模型 | 确认/拒绝/取消三路径；非交互默认策略测试；不阻塞事件流渲染；无扩展时不引入额外 UI |
| **A6a** | 示例扩展：`protect-env` | 基于**校验后的 `args`** 对 `write`/`edit` 解析规范化真实路径，拒绝 `.env` / `.env.*`（区分 `.env.example` 策略）；`bash` 做保守模式匹配并明确「非安全边界」；示例放 `examples/extensions/` | A2 | S | 可 dogfood（路径匹配纯函数） | 真实路径/相对路径/`..` 变体被拦；`.env.example` 不误杀（若允许）；README/示例注释说明局限 |
| **A6b** | 示例扩展：工具审批（交互 + 策略） | 审批扩展：`write`/`edit` 首次改目录前 `confirm` → 会话内 `Set` 记住；`bash` 只读前缀放行、危险命令显式确认；非交互按 `--permission` 策略拒绝写操作并给清晰 reason；只依赖 A5 的 `confirm` 与 A2 | A2, A5 | M | 强模型 | TUI 允许/拒绝/记住本会话；非交互 `allow-readonly` 拒绝写；拒绝后工具错误结果回填模型且循环继续 |
| **A6c** | 示例扩展：Git 快照 | **先补详细设计**：触发时机（`turn_end`/`agent_end`）、存储格式（`custom` entry 记 snapshot commit/tree）、回滚命令与边界（不覆盖用户工作区、只针对自身改动？）、与 git 仓库外行为；实现放独立扩展示例或 `@kern/plugin-git-checkpoint` | A2, A4 | M | 强模型（先 design） | 设计评审通过后实现；快照不污染模型上下文；无 git 仓库时友好跳过；回滚有测试 |
| **A7** | 扩展加载开关与信任边界收尾 | `--no-extensions`（关闭显式 + 项目自动发现）；builtin 扩展概念（受信任、可单独关闭）；`--extension` 重复/不存在/加载失败错误文案固定；`--trust-project-extensions` 与内置开关组合矩阵 | A1 | S | 强模型 | 开关矩阵测试；关掉扩展行为与无扩展一致；项目目录不在信任开关下仍不执行 |
| **A8** | 扩展系统集成测试与文档同步 | 多扩展顺序聚合/短路/异常隔离/禁用回归；`docs/architecture.md`、`plugin-system.md` 更新为实际 API（含与目标设计差异）；`/help` `/plugins` 文案；change 归档 | A1~A7 | S | 强模型 | `bun run check` 全绿；文档与代码 API 一致；现有 `hello-status` 示例仍可用 |

---

## 三、P3-B 可选工具包与 Skills（M4c）

详细候选见 [more-features.md](./more-features.md) 第一、三节。核心原则：`@kern/tools` 只依赖 `@kern/agent` 的类型，不依赖 `cli`；`cli` 决定启用哪些工具；默认核心 4 工具（read/write/edit/bash）行为不变。

| ID | 切片 | 交付物与边界 | 依赖 | 规模 | 执行建议 | 验收要点 |
| --- | --- | --- | --- | --- | --- | --- |
| **B1** | `@kern/tools` 包脚手架与工具契约 | 新建 `packages/tools`（`@kern/tools`，零运行时依赖，仅 type import `@kern/agent`）；统一 `createXTool(cwd)` 工厂返回 `AgentTool`；共享路径解析/结果格式 helper；根 tsconfig/workspace 自动生效（`packages/*`） | 无 | S | 强模型 | 包可独立 typecheck/test；不 import `cli`/`ai` 运行时；工具参数 JSON Schema 严格可被现有校验器校验 |
| **B2** | `glob` 与 `ls` 工具 | `glob { pattern, path? }` 用 `Bun.Glob(pattern).scan({ cwd, onlyFiles: true })`；`ls { path? }` 用 `readdirSync(withFileTypes)` 列目录；结果截断上限、越界路径相对 cwd 解析；错误信息清晰 | B1 | S | 可 dogfood（纯格式化/排序函数） | 临时目录 fixture 测试；空目录/大目录截断/不存在路径错误；不修改文件系统 |
| **B3** | `grep` 工具 | 优先探测系统 `rg`（Bun.spawn，参数数组无 shell）并尊重 `.gitignore`；无 `rg` 时回退 Node fs 递归 + 简单正则；支持 pattern/path/glob；输出行号+路径+截断；超时/失败转 isError | B1 | M | 强模型（进程/回退边界） | mock/真实 fixture 两种后端测试（至少回退路径）；非正则非法 pattern 报错；大输出截断；AbortSignal 取消 |
| **B4** | CLI 工具选择与模型工具接线 | `--tools read,write,edit,bash,glob,grep`（或 `--tool` 重复）启用工具子集；默认仍是核心 4 个；未安装 `@kern/tools` 时保持原行为；与扩展工具合并顺序/重名策略与 A1 一致；system prompt 工具清单/规则同步 | B1, B2, B3, A1（重名策略） | M | 强模型 | `--tools` 解析/未知工具报错；关闭可选工具包核心行为不变；system prompt 只描述启用工具；CLI e2e 测试 |
| **B5** | Skills 发现与渐进披露 | 扫描 `~/.kern/skills/<name>/SKILL.md`、项目 `.kern/skills/` 与兼容 `.agents/skills/`；手写 frontmatter 解析（name/description，无 YAML 依赖）；system prompt 只注入技能清单+路径；不自动读全文；同名优先级明确；截断/缺失描述容错 | B1（可选） | M | 混合（frontmatter 解析纯函数可 dogfood） | 临时目录 fixture：多来源、同名覆盖、坏 frontmatter 跳过/告警；prompt 含 name/description/path；无 skills 时 prompt 不变 |
| **B6** | `/skill:<name>` 强制加载 | 斜杠命令把对应 `SKILL.md` 全文 + 用户 args 拼成一条 user message 发送；未知技能给 overlay/错误；TUI 与 print 模式行为明确（print 可支持 `-p "/skill:name args"` 预处理或仅 TUI） | B5, A3（若复用命令表） | S | 混合 | 技能存在/不存在/重复参数测试；不把全文塞进 system prompt；与普通 prompt 落盘一致 |
| **B7** | Prompt Templates | `.kern/prompts/<name>.md` 加载；`/review 参数` 或 `$ARGUMENTS` 替换展开为 user 文本；TUI/CLI 输入预处理；不存在模板回退未知命令；模板目录隔离/不执行代码 | B5（可独立） | S | 可 dogfood（替换纯函数） | 模板替换/`$ARGUMENTS`/空参数/未知模板测试；展开后才进入 session 落盘；help 列出模板 |
| **B8** | 可选工具扩展（低优先） | `git_diff`/`git_status`（只读 Bun.spawn git）、`web_fetch`（fetch + 去标签/截断）、`todo_write`（依赖 A4 custom entry 持久化 + system prompt 注入未完成项） | B1, A4（todo） | S each | 混合 | 每个工具独立测试；不启用时零影响；`todo_write` 的 custom entry 不进模型消息但重启可读回 |

---

## 四、P3-C MCP 客户端（M6）

详见 [more-features.md](./more-features.md) 第五节。v1 范围建议只做 **stdio 传输 + tools/list + tools/call**；不做 resources/prompts/sampling/HTTP。

| ID | 切片 | 交付物与边界 | 依赖 | 规模 | 执行建议 | 验收要点 |
| --- | --- | --- | --- | --- | --- | --- |
| **C1** | JSON-RPC stdio 客户端核心 | 新建 `packages/mcp`（或 `cli/src/mcp/`）；`Bun.spawn` 起子进程，NDJSON 一行一条；请求 id 关联、响应/通知分流、`initialize` → `notifications/initialized` → `tools/list` → `tools/call`；超时、子进程退出、stderr 转发/日志；`close()` 清理 | 无 | M | 混合（协议编解码/关联器可 dogfood） | 用本地 fixture server 测 initialize/list/call/错误/超时/退出；无外部网络；重复 close 幂等 |
| **C2** | MCP 工具 → `AgentTool` 适配 | `inputSchema` 直接作为 `parameters`，但明确我们手写 JSON Schema 校验子集限制（不支持的 schema 字段告警/降级策略）；`content` 映射 `TextContent[]`；`isError`；`details` 保留原始结果；调用传 `AbortSignal` | C1 | S/M | 强模型 | fixture 工具调用成功/失败/超时/中止；schema 不兼容有可诊断行为；工具名冲突策略与 A1 一致 |
| **C3** | 接入配置与生命周期 | 配置方式（建议：扩展 API 或 `.kern/mcp.json` 显式白名单，禁止隐式执行未知命令）；会话启动加载、`/plugins` `/tools` 展示来源、会话 dispose/退出时 kill 子进程（含 SIGINT 路径）；print/TUI 行为一致 | A1, A2, C1, C2 | M | 强模型 | 配置解析/缺失/非法报错；退出不遗留子进程；禁用开关后行为不变 |
| **C4** | fixture server、集成测试与文档 | 仓库内最小 MCP fixture（脚本）；CLI e2e 调工具；README/architecture/示例扩展说明；安全与信任边界文档 | C1~C3 | S | 混合 | `bun run check` 全绿；fixture 测试稳定无端口/时序 flake |

---

## 五、P3-D RPC / SDK（M7）

详见 [more-features.md](./more-features.md) 第六节。

| ID | 切片 | 交付物与边界 | 依赖 | 规模 | 执行建议 | 验收要点 |
| --- | --- | --- | --- | --- | --- | --- |
| **D1** | `--mode rpc` 协议与模式骨架 | stdin 逐行 JSON 命令：`prompt` / `steer` / `abort`（运行时 `set_model` 与既有「仅启动时切换模型」决策冲突，v1 不做，需先改决策）；stdout 仅 JSONL 事件（复用 JSON 序列化），日志走 stderr；复用 `AgentSession`；错误/退出码约定 | 无 | M | 强模型 | 管道驱动两轮 prompt 测试（子进程 stdin/stdout）；abort/非法 JSON/未知命令行为；不污染 print/JSON/TUI 模式 |
| **D2** | 各包公开 SDK 导出整理 | `@kern/ai` / `@kern/agent` / `@kern/cli` 的 `src/index.ts` 审阅补齐：`AgentSession`、`SessionManager`、扩展类型、必要类型导出；package.json exports 检查；README SDK 用法片段 | 无 | S | 强模型 | 独立脚本 import 各包可完成一轮 prompt（不经过 CLI 入口）；类型导出无循环依赖 |
| **D3** | 观测 / 导出（可选） | `--json`/print 结束汇总 token stderr 行（若未做）；会话导出 Markdown/HTML 脚本放 `scripts/`；usage 统计复用 `stats-provider` 纯函数 | B? 无 | S | 可 dogfood（导出格式化） | 导出包含 user/assistant/tool 摘要与 usage；不修改会话文件；脚本测试 |

---

## 六、P3-E TUI 可选增强

详见 [tui.md](./tui.md) 第一、二节（历史设计参考）。

| ID | 切片 | 交付物与边界 | 依赖 | 规模 | 执行建议 | 验收要点 |
| --- | --- | --- | --- | --- | --- | --- |
| **E1** | 斜杠命令自动补全 | 输入以 `/` 开头时显示匹配的内置命令 + 扩展命令 + 模板/技能命令（来自 A3 / B7）；上下键选择/Tab 补全/Enter 执行；与历史召回/overlay 滚动冲突处理；纯函数过滤候选可测 | A3（命令表） | M | 混合（过滤/布局纯函数可 dogfood） | 组件/控制器测试：候选过滤、Tab、Esc 关闭、无匹配不弹；不破坏普通输入/粘贴换行 |
| **E2** | Markdown 渲染 | 手写最小 Markdown 子集渲染（标题/粗体/行内代码/代码块/无序列表/换行），零新依赖；仅 assistant 文本启用；超长行截断保持终端宽度；流式增量渲染不闪烁 | 无 | M | 混合（纯解析函数可 dogfood） | 快照/单测覆盖各语法与嵌套边界；宽字符/长代码块不撑高；关闭时行为不变（可留开关） |
| **E3** | 运行时 `/model` 切换（**hold**） | 先修订既有决策「模型切换仅启动时，不做运行时切换」；需要多模型连接配置、会话 `model_change` entry 生产、运行时安全切换（空闲/运行中策略）、picker/命令交互、`Agent` 模型更新与 UI footer 同步 | 需先改决策；M5b `model_change` reserved | L | 强模型（先 spec） | 未改决策前不解冻；改决策后需验证当前会话切换不破坏 transcript、重开恢复模型一致 |

---

## 七、每个切片开工前的检查清单

1. 是否 3+ 非测试代码文件 / 跨包 / 改协议或循环？是 → 先在 `docs/changes/<change-id>/` 写 proposal / design / tasks 并等确认。
2. 是否属于红灯（跨层生命周期、异步闭包、控制器接线、安全边界、依赖/脚手架变更）？是 → 主模型直接写；绿灯纯函数/单组件 → 主模型写测试契约，派 Kern + OpenCode Go 实现，再做门禁与 review。
3. 是否需要改 `@kern/ai` / `@kern/agent`？默认不允许；若新增通用回调/协议字段，先回答「换一个宿主还需要它吗」。
4. 是否依赖前置切片（见上表）？未完成前置不并行硬做。
5. 完成后同步：`docs/architecture.md`、本文件 / `outline.md` 状态、`docs/changes/README.md`、必要时 `.agents/memory/decisions.md`，并运行 `bun run format` / `bun run format:check` / `bun run check`。

## 八、明确仍不做的项（与 D15/现有非目标一致）

- 不内置 Anthropic Messages / OpenAI Responses / Gemini 等原生协议 Provider（只用 OpenAI Chat Completions 兼容端点或网关）。
- 不内置多 Agent 编排 / DAG / sub-agent 调度器、不内置 plan mode。
- 不把权限沙箱硬编码进工具（审批/路径保护以扩展提供，真实边界靠沙箱/审批策略）。
- 不在内核 `@kern/agent` / `@kern/ai` 增加插件注册表或扩展生命周期代码。

# TUI 与交互模式升级方案

> 目标：支持在终端里多轮对话、**流式显示思考内容与正式回答**、查看工具折叠卡片、中途插话（steer/followUp）、Esc 中断，以及底部状态栏实时展示**已加载扩展 / 工具、Token 用量、缓存命中率、上下文占比**。
> 架构红线：**TUI 不进 `agent` / `ai`，不把 `Agent` 改成 TUI 专用形态**。`agent` 输出 `AgentEvent`，TUI 只订阅事件并调用 `session.prompt` / `agent.steer` / `agent.followUp` / `agent.abort`。
> 状态说明（2026-12-27）：本文是 T0–T7 设计与复盘存档，核心 TUI 已实现；`/compact` 已在 M5b 实现；文中提到的运行时 `/model`、斜杠补全、扩展快捷键等未实现或已调整项，以 [outline.md](./outline.md) 优先级表为准；P3-E 细分见 [p3-breakdown.md](./p3-breakdown.md)（E3 hold）。

## 一、技术选型决定：React Ink（依赖隔离在 `@kern/tui` 包）

经讨论决定采用 NPM 成熟生态 **React Ink**（`ink` + `react`），而不是自研 ANSI 渲染器或照搬 PI 的 `pi-tui`。

### 为什么用 Ink 是合适的

1. **学习目标对齐**：本项目要深入模仿学习的是 PI 的 **Agent 架构、循环、事件协议、会话与扩展机制**，不是终端字符网格的差分渲染算法。用 Ink 外包掉光标移动、重绘与布局，注意力更集中。
2. **生产级验证充分**：Claude Code、Gemini CLI 等主流 coding agent 的终端界面都基于 React Ink，长列表、流式更新、输入框、弹窗组件生态都很成熟，NPM 生态完全能胜任。
3. **布局迭代成本低**：借鉴 PI 的界面布局时，用声明式组件组合/调整远比手写 ANSI 光标序列快得多。

### 依赖与包边界（重要：不把 react/ink 污染进内核）

- 新建独立 workspace 包 **`packages/tui`（`@kern/tui`）**：
  - `package.json` 的 `dependencies` 放 `ink`、`react`（加依赖单独成一个 commit）。
  - 只放纯视图组件（`ChatView`、`MessageBlock`、`ThinkingBlock`、`ToolCard`、`StatusFooter`、`EditorInput`、弹窗列表），**不 import `@kern/cli`**；输入数据来自 props（视图模型）和 `@kern/agent` 的事件类型。
  - `cli` 的 `interactive` 模式把会话状态转成 props 传给 `@kern/tui`。
- 内核依赖隔离：`@kern/ai` 和 `@kern/agent` **依然保持 0 运行时依赖**；`cli` 的非交互模式（print / json）不加载 Ink。
- `tsconfig.json` 需开启 `"jsx": "react-jsx"`；oxlint 配置确认支持 tsx / react hooks 规则。

### 布局方案借鉴 PI（借布局与交互，不照搬 `pi-tui` 渲染层）

PI 官方用的是自研 `pi-tui`（差分终端网格 buffer，`packages/tui/src/components/` 下有 `editor.ts`、`loader.ts`、`markdown.ts`、`select-list.ts`、`box.ts` 等组件），我们用 Ink 组件对应复刻它的布局分工：

| PI 中的组件（`pi-tui` / `coding-agent`） | 我们在 `@kern/tui`（Ink）的对应组件 | 职责 |
| --- | --- | --- |
| `Markdown` / 消息流容器 | `<ChatView>` + `<MessageBlock>` | 按时间顺序渲染 user / assistant / tool 消息流 |
| `Loader`（加载动画） | `<StatusIndicator>` | 模型生成中或工具执行中显示 spinner + 当前动作（如 `正在执行 bash...`） |
| `Editor` | `<EditorInput>` | 底部多行输入框、历史输入 ↑↓、斜杠命令补全 |
| `SelectList` / 弹窗 | `<OverlayList>`（基于 Ink 组件自绘简单列表） | `/model`、`/plugins`、`/tools` 选择器与详情面板 |
| `FooterComponent` | `<StatusFooter>` | 底部两行状态栏（详见第四节） |

## 二、包与层怎么串

```
packages/tui (新包 @kern/tui，依赖 ink + react)
  纯视图组件 + 虚拟输入解析 / 视图状态 reducer（测试无需真实 TTY）
  ↑ 被依赖
packages/cli
  src/modes/interactive-mode.ts：创建 AgentSession + 订阅事件 → 转成视图模型 → 挂载 Ink App
  src/interactive/adapter.ts：把 AgentEvent 归约为对话块列表（纯函数，易单测）
  src/interactive/stats-provider.ts：统计 token / 缓存 / 上下文 / 已加载扩展（带缓存）
  src/interactive/slash-commands.ts：/model /new /thinking /plugins /tools /compact /exit
```

## 三、交互状态与「思考块 + 回答块」流式渲染设计（重点补全）

### 用户输入行为

| 场景 | 行为 | 调用的接口 |
| --- | --- | --- |
| 空闲时回车 | 发送新 prompt | `session.prompt(text)` |
| 运行中回车（普通输入） | 作为 steering 在当前回合结束后注入 | `session.agent.steer(userMsg)` |
| 运行中 `Alt+Enter`（或 `/queue` 前缀） | 作为 followUp 在整轮结束后注入 | `session.agent.followUp(userMsg)` |
| `Esc`（或运行中两次 `Ctrl+C`） | 中断当前模型流与正在跑的 bash | `session.abort()` |
| `/` 开头 | slash 命令（`/thinking`、`/plugins`、`/tools` 等） | 命令分发器（含扩展 `registerCommand` 注册的命令） |

### 1. 双流分块数据模型（不要只用一个字符串累加）

一次运行中模型可能多次交替出现 `思考 → 说话 → 调工具 → 再思考`。视图模型用**有序的块列表**表示一条助手消息的时间线：

```ts
type AssistantBlock =
  | {
      kind: 'thinking'
      blockKey: string // 唯一键：`${runId}:${messageSeq}:${contentIndex}`
      text: string
      status: 'streaming' | 'done'
      startedAt: number
      durationMs?: number
    }
  | { kind: 'text'; blockKey: string; text: string }
  | {
      kind: 'tool'
      blockKey: string // toolCallId
      toolCallId: string
      toolName: string
      argsPreview: string
      status: 'running' | 'done'
      isError?: boolean
      durationMs?: number
      resultPreview?: string
    }
```

归约规则（放在 `cli/src/interactive/adapter.ts` 纯函数里，好测）：
- `message_start`（assistant）：为该消息建空块容器并追加到消息流末尾。
- `message_update` + `thinking_start`：按 `contentIndex` 在对应助手消息块列表的末尾追加一个 `thinking` 块（若该 `contentIndex` 已有 thinking 块则复用），状态 `streaming`。
- `message_update` + `thinking_delta`：找到对应 `contentIndex` 的 thinking 块，追加 `text`。
- `message_update` + `thinking_end`：把该 thinking 块标为 `done`，填入 `durationMs`。
- `message_update` + `text_delta`：追加到对应 text 块（若当前有仍在 streaming 的 thinking 块，顺手将其标为 `done`）。
- `tool_execution_start` / `tool_execution_end`：追加/更新 tool 卡片块（保留完成先后顺序用于界面展示，数据源 `message.content` 里仍有原始顺序）。

### 2. 思考块的显示与折叠策略

| 状态 | 界面表现 | 设计理由 |
| --- | --- | --- |
| `streaming`（正在思考） | 默认**展开**流式显示，暗灰字（Ink `<Text dimColor italic>`）+ 左侧竖线边框 `<Box borderStyle="single" borderColor="gray" flexDirection="column">` | 满足“想观察模型怎么想”的需求，生成时有即时反馈 |
| `done` 且思考结束后 | 默认**折叠成一行摘要**：`▸ 已思考 3.2s · 210 字（按 Tab 展开 / 输入 /thinking 切换）` | 思考草稿往往很长，折叠后对话历史清爽，不被长篇思考刷屏 |
| 用户手动展开 / `/thinking` 全局开关 | `/thinking` 在 `auto（边生成边展开、结束折叠）`、`expand（全部展开）`、`hide（只显示折叠行/完全隐藏）` 三态间切换；快捷键（如 `Tab` 或 `Ctrl+T`）切换最近一个思考块 | 兼顾学习与日常使用 |

注意：**非 TUI 的普通文本模式已由 `--thinking` 支持**（已实现，见 `packages/cli/src/print-mode.ts`），TUI 负责的是更丰富的折叠/展开交互。本地 LM Studio 的 Qwen 只在部分回合产生 `thinking_delta`，没有思考事件的回合不渲染 thinking 块，这是正常的。

### 3. 性能：流式合帧与统计缓存

- Ink 每次 `setState` 都可能触发一次布局与重绘；`thinking_delta` / `text_delta` 很碎（一秒几十个小 chunk）。在 `interactive-mode` 层做一个**30~50ms 缓冲桶**：chunk 先推进 ref 缓冲，定时或微任务批量 `setState` 一次；卸载时清理 timer。
- 统计信息按 `messages.length` / `sessionManager` entry 数做缓存，不在每帧全量遍历消息（PI 的 `FooterComponent.getSessionStats()` 专门用 `entryCount + leafId + model` 做缓存键，就是这个原因）。

### 4. 非 TTY 环境兜底

- 如果 `process.stdin.isTTY` 为 false（管道输入），自动回落到现有 `runPrintMode`（支持 `git diff | kern -p "review"`），不挂载 Ink（避免 Ink 在非 TTY 下读 raw mode 报错）。

## 四、底部状态栏设计（借鉴 PI，显示插件 / Token / 缓存 / 上下文）

### PI 官方 Footer 真实做法（参考源码结论）

查了 PI 的 `packages/coding-agent/src/modes/interactive/components/footer.ts` 与 `footer-data-provider.ts`，PI 的状态栏是**两行结构**：

- **第 1 行（用量与模型）**：
  - 左侧拼接：`↑<输入累计>`（如 `↑12.3k`）、`↓<输出累计>`、`R<cacheRead>`、`W<cacheWrite>`、`CH<缓存命中率%>`、`$<费用>`、上下文占用 `<百分比>%/<上下文窗口> (auto)`。
  - 颜色规则：上下文占用 `>70%` 用警告色，`>90%` 用错误色，其余正常色。
  - 右侧对齐：当前模型名（如 `gpt-5 • high` 带思考档位）。
- **第 2 行（路径与扩展状态）**：
  - `cwd`（家目录缩成 `~`）+ `(git 分支)` + 会话名（如果有）。
  - **扩展状态**：PI 并不是自动把扩展名字全列出来，而是提供一个 API —— **`ctx.ui.setStatus(key, text)`**！扩展自己调用它往 footer 塞一小段状态文本（例如 `mcp: 3 servers`、`checkpoint: clean`）。`FooterDataProvider` 内部用 `Map<key, text>` 收集，Footer 按键排序拼接展示。
- **缓存命中率算法**：`CH = cacheRead / (input + cacheRead + cacheWrite) * 100`，取**最近一次助手消息**的命中率；累计 `R` / `W` 则是所有 entry usage 累加。
- **Token 格式化**：`<1000` 原样显示，`1k~10k` 保留一位小数（`2.1k`），`>=10k` 四舍五入（`128k`）。

### Kern 的 `<StatusFooter>` 适配方案

- **第 1 行**：`↑<累计input> ↓<累计output> R<累计cacheRead> CH<最近缓存命中率% | —> ctx <当前input占比>%/<窗口k>` ｜ 右侧：`<model.id>`
- **第 2 行**：`<~缩写cwd> (<git分支>)` ｜ **插件与扩展状态区**：
  - 汇总显示：`扩展 N 个` + 各扩展自报的状态标签（例如 `[protect-env: on] [git-snap: clean]`）。
  - 想看完整插件名列表、来源文件、启停状态、各自注册了哪些工具：输入 **`/plugins`** 弹出 `<OverlayList>` 查看；输入 **`/tools`** 查看当前模型可调用的全部工具（含扩展注册的工具）。
- **扩展 API 对接**：未来 `ExtensionAPI` 里加一个 `pi.setStatus(key, text | undefined)`（对应 PI 的 `ctx.ui.setStatus`），`ExtensionRunner` 维护一个 `statuses: Map<string, string>` 和变更回调，`<StatusFooter>` 订阅更新。同时 `ExtensionRunner` 暴露只读方法 `getLoadedExtensions(): Array<{ name: string; source: string; toolNames: string[]; enabled: boolean }>` 给 `/plugins` 面板使用。

### 数据源的真实边界（实测踩点结论）

我们的 `Usage` 类型已有 `input`、`output`、`cacheRead`、`cacheWrite`、`totalTokens`，`openai-compatible.ts` 也已读取 `prompt_tokens_details.cached_tokens`。实测两个模型的差异：

1. **DeepSeek（云端）**：返回里既有 `prompt_tokens_details.cached_tokens`，也有非标准的 `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens`。当前适配器读 `cached_tokens` 已经能拿到值；后续在适配器加一行 `?? prompt_cache_hit_tokens` 兜底兼容只给非标准字段的网关即可。
2. **本地 LM Studio（Qwen）**：返回的 `usage` 里**没有 `cached_tokens` 字段**（只有 `prompt_tokens`、`completion_tokens`、`total_tokens`、`reasoning_tokens`）——本地的 KV Cache 命中不走 OpenAI usage 上报。因此本地模型时状态栏应显示 `R0 CH—`（无缓存统计数据），**不要把「无数据」显示成 `0%` 误导用户**（参考 PI：仅在 `cacheRead > 0 || cacheWrite > 0` 时才显示 `CH` 百分比）。若后续想估算本地前缀缓存效果，可另做标为「估算」的启发式指标，不混进真实 usage 字段。

## 五、前置依赖与动工时机建议

开工 TUI 前建议把顺序排成下面三步，避免界面先做出来却没有数据可显示：

1. **Spike 0：Bun + Ink 冒烟（半天内、先验证）**
   - 用 Bun 在 `packages/tui`（或临时 spike 目录）跑一个最小 Ink `<App>`：确认 `bun run` / `bun test`（`ink-testing-library`）能跑通；`tsc --noEmit` JSX 类型通过；`Ctrl+C` 与 `unmount()` 后终端 raw mode 和光标恢复正常；React Hooks lint 规则生效。
   - 若 Bun 1.4 对某个 Ink 子依赖（如 yoga-layout WASM 或 `process.stdin` 事件）有兼容问题，优先升级/锁定可用 Ink 版本，再决定退回自研行重绘（保留原备选方案的价值）。
2. **Spike / Slice 1：最小 `ExtensionRunner` 骨架（给 TUI 提供真实插件数据源）**
   - 不必先写完整插件市场：先实现 `packages/cli/src/extensions/` 的最小版——加载 TS 扩展文件、收集 `registerTool` / `on` / `registerCommand`、提供 `getLoadedExtensions()` 和 `setStatus` 事件。这样 TUI 第一版的「插件状态」就是**真实数据**而非占位符。
3. **Slice 2：Ink TUI 骨架 + 统计状态栏 + 思考折叠**

## 六、测试策略（不靠肉眼盯屏幕）

- 使用 `ink-testing-library`：在内存虚拟 stdout 里 render 组件，断言输出字符串包含期望文本（如思考折叠摘要、`CH` 缓存字段、插件名列表）。
- 逻辑与视图分离：`cli/src/interactive/adapter.ts`（事件 → 块列表）与 `stats-provider.ts`（token / 缓存 / 上下文统计）是纯 TypeScript 函数，用 `bun:test` 直接断言归约结果与统计公式（缓存命中率、格式化函数 `formatTokens`）。
- 控制器测试：用 faux provider 驱动真实 `AgentSession` + 模拟按键序列，断言 `steer` / `followUp` / `abort` 被正确调用，快捷键切换思考块折叠状态生效。

## 七、分阶段落地

- **阶段 1（Ink 对话骨架）**：消息流、流式思考块 + 正式回答块、基础输入框、Esc 中断、steer/followUp、`/exit` `/new` `/thinking`。
- **阶段 2（双行 Footer + 统计）**：Token 累计、缓存命中率（`CH`）、上下文占比（按 70% / 90% 变色）、模型名、cwd/git 分支。
- **阶段 3（插件联动）**：接入 `ExtensionRunner` 的 `getLoadedExtensions()` 与 `setStatus`，实现 `/plugins` 与 `/tools` 面板、扩展快捷键与自定义状态栏组件。

---

## 八、Dogfooding 自改进执行计划（TODO + 命令清单）

> 本节是一套**你可以逐条复制执行**的自举开发计划：用 Kern 驱动你本地的 Qwen 来写 Kern 的 TUI 功能，跑通测试后交给我（强模型）review 修改。
> 配套护栏已经内置在 CLI 里（无需再改内核）：
> - `--max-turns <n>`：防止本地模型陷入死循环无限调工具，超限安全停止并返回退出码 `2`（不是报错崩溃）；
> - `Ctrl+C`：第一次触发 `session.abort()` 优雅停止当前模型流与 bash 子进程（退出码 `130`），保留已生成的会话账本；卡住时再按一次强制退出。

### 0. 怎么用这份清单（纪律与节奏）

1. **一次只执行一个任务**：跑完该任务的命令 → 跑它的「硬验收」→ 检查 `git status` 有没有越界改文件 → **叫我 review**（直接说「Review T1」即可）→ 我审完或改完并确认全过后，再提交进入下一项。
2. **千万不要一口气把 T1~T6 全跑完再叫我**：那样多个切片的问题会混在同一个 diff 里，强模型 review 和回滚都会很痛苦。
3. **状态勾选**：每完成一项 review 和提交，把下面表格里的 `[ ]` 改成 `[x]`。
4. 所有 `bun run cli` 命令都在 kern 仓库根目录 `/Users/belos/code/personal/kern` 执行；若换终端位置，用 `git -C /Users/belos/code/personal/kern rev-parse --show-toplevel` 确认根路径。
5. CLI 已加 `--max-turns` 与 `SIGINT` 保护，且拦截违规越界改动在 Review 阶段兜底——但我仍建议本地模型只在指定白名单文件内工作。

### 1. 总 TODO 计划表

| 编号 | 任务与产物（文件白名单） | 执行者 | 单任务护栏 | 状态 |
| --- | --- | --- | --- | --- |
| T0 | 建立干净开发分支与基线（不新增代码） | 你（手动） | - | [ ] |
| T1 | 统计纯函数：`packages/cli/src/interactive/stats-provider.ts` + `.test.ts` | 本地 Qwen | `--max-turns 15` | [x] |
| T2 | 事件归约器：`packages/cli/src/interactive/adapter.ts` + `.test.ts` | 本地 Qwen | `--max-turns 20` | [x] |
| T3a | `@kern/tui` 包脚手架与 Ink 依赖安装 + 冒烟测试（依赖与 tsconfig 不走模型） | 强模型执行固定脚本 | - | [x] |
| T3b | 思考块组件：`packages/tui/src/components/thinking-block.tsx` + `.test.tsx`（测试由强模型写契约，实现由本地 Qwen 写） | 本地 Qwen + 强模型测试 | `--max-turns 12` | [x] |
| T3c | 状态栏组件：`packages/tui/src/components/status-footer.tsx` + `.test.tsx`（测试由强模型写契约，实现由本地 Qwen 写） | 本地 Qwen + 强模型测试 | `--max-turns 12` | [x] |
| T4 | 最小扩展运行时（纯内存聚合版）：`packages/cli/src/extensions/runner.ts` + `.test.ts`（强模型写测试契约） | 本地 Qwen 一次通过 | `--max-turns 10` | [x] |
| T5 | 输入框组件：`packages/tui/src/components/editor-input.tsx` + `.test.tsx`（强模型写测试契约） | 本地 Qwen 一次通过 | `--max-turns 10` | [x] |
| T6 | `<App>` 外壳与 `interactive` 模式接线：跨包集成与生命周期 | 强模型写（并修复真实 PTY 实测问题） | - | [x] |
| T7 | 全量验收 + 真实 PTY 端到端测试（本地 Qwen + 扩展工具 + `/plugins` + 退出码 0） | 强模型执行 | - | [x] |

> 设计说明：T1 / T2 / T3b / T3c / T4 / T5 都是「边界清晰、接口给定、测试可机械判定对错」的小切片，适合本地 Qwen；T3a 涉及包管理器与 tsconfig（已用 Bun 1.4 + Ink 8 + React 19 实测验证），用固定脚本最稳；T6 涉及异步订阅、闭包新鲜度与 Ink 卸载生命周期，最适合交给我直接实现（或用本地模型打草稿再由我重写关键部分）。

---

### T0 · 建立干净开发分支与基线

在 kern 根目录执行（先确保上一批文档与护栏改动已提交——执行时如果 `git status` 是干净的即可直接切分支）：

```bash
cd /Users/belos/code/personal/kern
git status --short
git checkout -b feat/tui-dogfood
bun run check
```

**硬验收**：`bun run check` 全绿（当前 99 条测试通过）。
**Review 点**：无需 review，确认分支名是 `feat/tui-dogfood` 即可。

---

### T1 · 统计纯函数 `stats-provider.ts`（Token / 缓存命中率 / 上下文占比）

- **只准创建这 2 个文件**：
  - `packages/cli/src/interactive/stats-provider.ts`
  - `packages/cli/src/interactive/stats-provider.test.ts`
- **硬验收**：`bun test packages/cli/src/interactive/stats-provider.test.ts && bun run typecheck`

复制执行：

```bash
cd /Users/belos/code/personal/kern

bun run cli \
  --base-url http://127.0.0.1:1234/v1 \
  --model qwen/qwen4-35b-a3b \
  --no-api-key \
  --thinking --show-tools \
  --max-turns 15 \
  --cwd /Users/belos/code/personal/kern \
  -p '你是 TypeScript 工程师。任务：只准创建以下 2 个文件，禁止修改或删除任何其他文件，禁止引入任何第三方依赖：
1. packages/cli/src/interactive/stats-provider.ts
2. packages/cli/src/interactive/stats-provider.test.ts

先用 read 工具读取 packages/ai/src/types.ts 确认 Message 与 Usage 类型定义（import type { Message, Usage } from "@kern/ai"），然后实现并导出以下精确契约：
- export function formatTokens(count: number): string
  规则：count < 1000 返回 String(Math.round(count))；1000 <= count < 10000 返回 (count/1000).toFixed(1)+"k"（如 2100 -> "2.1k"）；10000 <= count < 1000000 返回 Math.round(count/1000)+"k"（如 128000 -> "128k"）；count >= 1000000 返回 (count/1000000).toFixed(1)+"M"。
- export function computeCacheHitRate(usage: Usage): number | null
  规则：分母 d = usage.input + usage.cacheRead + usage.cacheWrite；若 d <= 0 或（usage.cacheRead === 0 且 usage.cacheWrite === 0）返回 null（表示上游未上报缓存统计，UI 显示 CH—）；否则返回 (usage.cacheRead / d) * 100。
- export interface UsageTotals { input: number; output: number; cacheRead: number; cacheWrite: number }
- export function computeUsageTotals(messages: Message[]): UsageTotals
  规则：只累加 role === "assistant" 的消息的 usage 对应四个字段（忽略其他 role 和缺省 usage），初始全 0。
- export interface ContextUsageStats { usedTokens: number; contextWindow: number; percent: number | null }
- export function computeContextUsage(messages: Message[], contextWindow: number): ContextUsageStats
  规则：找到最后一条 role === "assistant" 的消息，usedTokens = usage.input + usage.cacheRead + usage.cacheWrite（没有 assistant 消息则 usedTokens = 0）；contextWindow > 0 时 percent = usedTokens / contextWindow * 100，否则 percent = null。

在 stats-provider.test.ts 中用 bun:test 的 describe/test/expect 编写完整测试，必须覆盖：formatTokens 的 999/1000/9999/10000/999999/1000000 边界值、cacheHitRate 正常百分比与无缓存返回 null、混合 user/assistant/toolResult 只统计 assistant、contextWindow 为 0 返回 percent null、没有 assistant 消息时 usedTokens 为 0。
最后运行 bun test packages/cli/src/interactive/stats-provider.test.ts 确认全部通过。如果失败就修复这两个文件直到通过，完成后只回复测试结果和创建的文件名。'
```

**跑完自检（你自己先跑一遍硬裁判）**：

```bash
bun test packages/cli/src/interactive/stats-provider.test.ts && bun run typecheck
git status --short
```

**Review 点（对我说「Review T1」）**：
- 是否只新增了那 2 个文件（`?? packages/cli/src/interactive/`）；
- `cacheHitRate` 在本地无缓存字段时是否返回 `null` 而不是 `0`；
- `formatTokens` 边界与 `contextWindow` 除零保护是否正确。

---

### T2 · 事件流 → 对话块归约器 `adapter.ts`

- **只准创建这 2 个文件**：
  - `packages/cli/src/interactive/adapter.ts`
  - `packages/cli/src/interactive/adapter.test.ts`
- **硬验收**：`bun test packages/cli/src/interactive/adapter.test.ts && bun run typecheck`

复制执行：

```bash
cd /Users/belos/code/personal/kern

bun run cli \
  --base-url http://127.0.0.1:1234/v1 \
  --model qwen/qwen4-35b-a3b \
  --no-api-key \
  --thinking --show-tools \
  --max-turns 20 \
  --cwd /Users/belos/code/personal/kern \
  -p '你是 TypeScript 工程师。任务：只准创建以下 2 个文件，禁止修改任何已有文件（包括 stats-provider 那两个文件也不许动），禁止引入第三方依赖：
1. packages/cli/src/interactive/adapter.ts
2. packages/cli/src/interactive/adapter.test.ts

先用 read 工具读 packages/agent/src/types.ts 看 AgentEvent 与 AssistantMessageEvent 定义（import type { AgentEvent } from "@kern/agent"）。严格实现以下导出类型与函数签名（不得改名或改字段）：
export type ChatBlock =
  | { kind: "thinking"; key: string; contentIndex: number; text: string; status: "streaming" | "done"; startedAt: number; durationMs?: number }
  | { kind: "text"; key: string; contentIndex: number; text: string }
  | { kind: "tool"; key: string; toolCallId: string; toolName: string; argsPreview: string; status: "running" | "done"; isError?: boolean; durationMs?: number }
export interface ChatViewState { blocks: ChatBlock[]; assistantSeq: number; activeAssistant: boolean }
export function createChatViewState(): ChatViewState
export function applyAgentEvent(state: ChatViewState, event: AgentEvent): ChatViewState

归约规则（必须返回新 state 对象，绝不原地修改传入的 state 或 state.blocks 或其中的块对象）：
1. createChatViewState() 返回 { blocks: [], assistantSeq: -1, activeAssistant: false }。
2. event.type === "message_start" 且 event.message.role === "assistant"：返回新 state，assistantSeq 加 1，activeAssistant 设为 true，blocks 引用不变。注意 user 或 toolResult 的 message_start 不处理。
3. event.type === "message_end" 且 event.message.role === "assistant"：activeAssistant 设为 false，并把 blocks 里所有 status === "streaming" 的 thinking 块标为 status "done"（不设置 durationMs，保持 undefined）。
4. event.type === "message_update"：仅当 state.activeAssistant === true 时处理，否则直接返回原 state 引用。inner = event.assistantMessageEvent：
   - inner.type === "thinking_start"：key = "th-" + state.assistantSeq + "-" + inner.contentIndex；若已有同 key 块则不变，否则末尾追加 { kind: "thinking", key, contentIndex: inner.contentIndex, text: "", status: "streaming", startedAt: Date.now() }。
   - inner.type === "thinking_delta"：找 key === "th-" + state.assistantSeq + "-" + inner.contentIndex 的 thinking 块，不可变替换该块为 text 追加 inner.delta 的新对象；找不到则返回原 state。
   - inner.type === "thinking_end"：把该 thinking 块替换为 status: "done" 且 durationMs = Math.max(0, Date.now() - startedAt) 的新对象；找不到则返回原 state。
   - inner.type === "text_delta"：若 blocks 里存在 status === "streaming" 的 thinking 块，把它们标为 "done"（durationMs 保持 undefined）；再处理 text 块：key = "tx-" + state.assistantSeq + "-" + inner.contentIndex，有则不可变追加 text = inner.delta，无则在末尾新建 { kind: "text", key, contentIndex: inner.contentIndex, text: inner.delta }。
5. event.type === "tool_execution_start"：不受 activeAssistant 限制（真实事件顺序里工具是在 assistant 的 message_end 之后执行的！必须处理）。在末尾追加 { kind: "tool", key: "tool-" + event.toolCallId, toolCallId: event.toolCallId, toolName: event.toolName, argsPreview: (JSON.stringify(event.args) ?? "").slice(0, 80), status: "running" }。
6. event.type === "tool_execution_end"：同样不受 activeAssistant 限制。按 key === "tool-" + event.toolCallId 找到对应 tool 块（找不到则不变），不可变替换该块为 status: "done"、isError: event.isError、durationMs: event.durationMs 的新对象。禁止 push 到末尾或改变它在 blocks 中的索引位置。
7. 其他所有事件类型直接返回原 state 引用。

关键边界对照表（测试必须按此精确断言）：
| 场景 | 期望结果 |
| user 的 message_start | state 完全不变（assistantSeq 仍 -1，activeAssistant 仍 false，返回原引用） |
| 第 1 条 assistant 的 message_start | assistantSeq=0，activeAssistant=true |
| assistantSeq=0 时 contentIndex=0 的 thinking_delta "abc"（未发 thinking_start） | blocks 不变（不自动建 thinking 块） |
| assistantSeq=0 时 contentIndex=1 的 text_delta "hi" 后接另一个 contentIndex=2 的 text_delta "yo" | blocks 长度 +2，key 分别为 tx-0-1 和 tx-0-2 |
| text_delta 自动关闭 thinking 块后接 thinking_end 事件 | thinking 块已是 done，thinking_end 只把 durationMs 填上 |
| args 为 {"a":"1"} 且长度不超过 80 字符 | argsPreview 为 JSON 字符串原样 |

测试要求（在 adapter.test.ts 用 bun:test）：覆盖上面边界对照表全部行，外加：thinking_delta 累积后在 text_delta 到来时 status 变 done 且 durationMs 为 undefined；两个不同 contentIndex 的 thinking 不串台；activeAssistant=false 时 message_update 返回原引用（=== 断言）；并行工具 call_A 先发 start、call_B 后发 start（注意发送时 assistant 已 message_end、activeAssistant=false），call_B 先 tool_execution_end 而 blocks 中 call_A 仍在 call_B 前面且 A 状态更新正确；深冻结 Object.freeze(state) 与 Object.freeze(state.blocks) 调用 applyAgentEvent 不抛 TypeError。最后运行 bun test packages/cli/src/interactive/adapter.test.ts 直到全过。

代码风格硬约束：单引号、无分号、禁止尾逗号（trailingComma: none）、相对 import 显式带 .ts 或 .tsx 后缀（如 "./adapter.ts"）；文件写完后必须先运行 bun run format，再运行指定测试，最后运行 bun run check（含 typecheck/lint/format:check/test）全部通过才算完成'
```

**跑完自检**：

```bash
bun run format:check && bun test packages/cli/src/interactive/adapter.test.ts && bun run check
git status --short
```

**Review 点（对我说「Review T2」）**：
- 纯函数不可变性是否真实（旧 `state.blocks` 数组和块对象没有被原地改）；
- `contentIndex` 键是否区分了同一轮里不同块的 text 与 thinking；
- 并行 `tool_execution_end` 乱序时是否原地更新而不改变数组顺序。

---

### T3a · 手动建 `@kern/tui` 脚手架并安装 Ink（不走本地模型）

> 用固定脚手架装依赖最稳：版本组合（`ink@8.0.0` + `react@19.3.1` + `@types/react@19.3.4` + `ink-testing-library@4.0.0`）已在 Bun 1.4.2 下实测通过 `bun test` 和 `tsc --noEmit`。按规范依赖与代码分两个提交或单独依赖提交。

1. 先打开根目录 `tsconfig.json`，在 `compilerOptions` 里加一行 `"jsx": "react-jsx",`，并在 `paths` 里加一行 `"@kern/tui": ["./packages/tui/src/index.ts"]`（位置参考 `"@kern/ai"` 那一行）。
2. 执行下面这段固定脚本创建包文件并安装：

```bash
cd /Users/belos/code/personal/kern
mkdir -p packages/tui/src

cat > packages/tui/package.json <<'EOF'
{
  "name": "@kern/tui",
  "version": "0.2.0",
  "private": true,
  "type": "module",
  "module": "./src/index.ts",
  "types": "./src/index.ts",
  "exports": {
    ".": "./src/index.ts"
  },
  "dependencies": {
    "ink": "8.0.0",
    "react": "19.3.1"
  },
  "devDependencies": {
    "@types/react": "19.3.4",
    "ink-testing-library": "4.0.0"
  }
}
EOF

cat > packages/tui/src/index.ts <<'EOF'
export {}
EOF

cat > packages/tui/src/smoke.test.tsx <<'EOF'
import { expect, test } from 'bun:test'
import { Text } from 'ink'
import { render } from 'ink-testing-library'

test('ink package renders under Bun', () => {
  const app = render(<Text color="green">tui-ok</Text>)
  expect(app.lastFrame()).toContain('tui-ok')
  app.unmount()
})
EOF

bun install
bun test packages/tui/src/smoke.test.tsx
bun run typecheck
```

**硬验收**：`bun test packages/tui` 冒烟测试通过，`bun run typecheck` 通过。验收通过后单独提交依赖（告诉我「T3a 好了，帮我单独提交依赖」我来提交最稳）。删除 `smoke.test.tsx` 可留到 T7 清理（避免无关文件让模型误改）。

---

### T3b · `<ThinkingBlock>` 思考块组件（本地 Qwen 写）

- **白名单**：只准新建 `packages/tui/src/components/thinking-block.tsx` 与 `packages/tui/src/components/thinking-block.test.tsx`；只准在 `packages/tui/src/index.ts` **末尾追加一行**导出，不得改动该文件其他内容。
- **硬验收**：`bun test packages/tui/src/components/thinking-block.test.tsx && bun run typecheck`

复制执行：

```bash
cd /Users/belos/code/personal/kern

bun run cli \
  --base-url http://127.0.0.1:1234/v1 \
  --model qwen/qwen4-35b-a3b \
  --no-api-key \
  --thinking --show-tools \
  --max-turns 15 \
  --cwd /Users/belos/code/personal/kern \
  -p '你是 React Ink 工程师。任务：为 @kern/tui 包实现思考块组件，严格限制文件改动范围：
1. 新建 packages/tui/src/components/thinking-block.tsx
2. 新建 packages/tui/src/components/thinking-block.test.tsx
3. 只允许在 packages/tui/src/index.ts 文件末尾追加一行 export { ThinkingBlock } from "./components/thinking-block.tsx"，禁止改动 index.ts 的其他行，禁止改任何其他文件。

技术要求：
- 从 react 导入需要的 React 语法（项目 tsconfig 已配 jsx react-jsx），从 ink 导入 Box 和 Text；不要用任何 emoji。
- 导出接口和组件：export interface ThinkingBlockProps { text: string; status: "streaming" | "done"; durationMs?: number; expanded: boolean }；export function ThinkingBlock(props: ThinkingBlockProps)。
- expanded 为 true 时：返回 <Box flexDirection="column" borderStyle="single" borderColor="gray" paddingX={1}><Text dimColor italic>{props.text === "" ? "…" : props.text}</Text></Box>。
- expanded 为 false 时（折叠态）：只渲染一行 <Text dimColor>…</Text>：
  · 若 props.durationMs 是有限数字（typeof props.durationMs === "number" 且不为 NaN），先算 seconds = (props.durationMs / 1000).toFixed(1)，行内容为 `▸ 已思考 ${seconds}s · ${props.text.length} 字（Tab 展开）`；
  · 否则行内容为 `▸ 已思考 · ${props.text.length} 字（Tab 展开）`。
- 禁止 import @kern/cli 或 @kern/agent。

测试文件用 bun:test 与 ink-testing-library 的 render（import { render } from "ink-testing-library"），每次 render 后记得 app.unmount()，断言 app.lastFrame()：1) expanded=true 时输出包含完整思考文本；2) expanded=false 且 durationMs=3200 时包含 3.2s 与字数；3) expanded=false 无 durationMs 时不包含 s 秒数而是字数；4) text 为空且 expanded=true 不抛错。运行 bun test packages/tui/src/components/thinking-block.test.tsx 确保全部通过。

代码风格硬约束：单引号、无分号、禁止尾逗号（trailingComma: none）、相对 import 显式带 .ts 或 .tsx 后缀（如 "./adapter.ts"）；文件写完后必须先运行 bun run format，再运行指定测试，最后运行 bun run check（含 typecheck/lint/format:check/test）全部通过才算完成'
```

**跑完自检**：

```bash
bun test packages/tui/src/components/thinking-block.test.tsx && bun run typecheck
git diff packages/tui/src/index.ts
git status --short
```

**Review 点（对我说「Review T3b」）**：
- `index.ts` diff 是否只有一行新增；
- 折叠与展开两态输出是否严格符合格式、无 emoji 混入。

---

### T3c · `<StatusFooter>` 状态栏组件（本地 Qwen 写）

- **白名单**：新建 `packages/tui/src/components/status-footer.tsx` 与 `packages/tui/src/components/status-footer.test.tsx`；只在 `packages/tui/src/index.ts` 末尾追加一行导出。
- **硬验收**：`bun test packages/tui/src/components/status-footer.test.tsx && bun run typecheck`

复制执行：

```bash
cd /Users/belos/code/personal/kern

bun run cli \
  --base-url http://127.0.0.1:1234/v1 \
  --model qwen/qwen4-35b-a3b \
  --no-api-key \
  --thinking --show-tools \
  --max-turns 15 \
  --cwd /Users/belos/code/personal/kern \
  -p '你是 React Ink 工程师。任务：为 @kern/tui 实现两行状态栏组件，严格限制文件范围：
1. 新建 packages/tui/src/components/status-footer.tsx
2. 新建 packages/tui/src/components/status-footer.test.tsx
3. 只允许在 packages/tui/src/index.ts 末尾追加一行 export { StatusFooter } from "./components/status-footer.tsx"，不改 index.ts 其他行，不改其他文件。不要 import @kern/cli。

组件契约（精确导出）：
export interface StatusFooterProps {
  modelId: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheHitRate: number | null
  contextPercent: number | null
  contextWindow: number
  cwdLabel: string
  gitBranch?: string
  extensionStatuses: Array<{ key: string; text: string }>
  extensionCount: number
}
export function StatusFooter(props: StatusFooterProps)

渲染要求：
- 最外层 <Box flexDirection="column">，里面两行。
- 第 1 行：<Box justifyContent="space-between" width="100%">，左侧一个 <Text> 拼接统计文本（段之间用单个空格分隔）：先写 `↑${props.inputTokens} ↓${props.outputTokens}`；若 props.cacheReadTokens > 0 或 props.cacheHitRate !== null 则追加 ` R${props.cacheReadTokens}`；接着追加 ` ${props.cacheHitRate === null ? "CH—" : "CH" + props.cacheHitRate.toFixed(1) + "%"}`；最后追加一段上下文文本（单独一个 <Text> 包起来方便变色）：`ctx ${props.contextPercent === null ? "?" : props.contextPercent.toFixed(1) + "%"}/${props.contextWindow}k`，该 Text 的 color 属性：contextPercent > 90 时 color="red"，> 70 时 color="yellow"，其他情况不设 color。右侧 <Text color="cyan">{props.modelId}</Text>。
- 第 2 行：<Text dimColor>…</Text>，内容为：props.cwdLabel +（props.gitBranch 存在时拼 ` (${props.gitBranch})`）+ ` · 扩展 ${props.extensionCount} 个`，再取 props.extensionStatuses.map(s => s.text).join("  ") 得到 statusText，若 statusText 非空则末尾追加 ` · ${statusText}`。
- 不用 emoji（箭头 ↑ ↓ 属于普通符号可以用）。

测试用 ink-testing-library 的 render 并 unmount，断言：cacheHitRate 为 null 时 frame 含 CH— 且不含 CH0；cacheHitRate=65 时含 CH65.0%；extensionCount=2 且 extensionStatuses=[{key:"mcp", text:"mcp: 3 servers"}] 时第二行含 `扩展 2 个` 和 `mcp: 3 servers`；modelId 显示在输出里。运行 bun test packages/tui/src/components/status-footer.test.tsx 直到通过。

代码风格硬约束：单引号、无分号、禁止尾逗号（trailingComma: none）、相对 import 显式带 .ts 或 .tsx 后缀（如 "./adapter.ts"）；文件写完后必须先运行 bun run format，再运行指定测试，最后运行 bun run check（含 typecheck/lint/format:check/test）全部通过才算完成'
```

**跑完自检**：

```bash
bun test packages/tui/src/components/status-footer.test.tsx && bun run typecheck
git status --short
```

**Review 点（对我说「Review T3c」）**：
- 是否误把 null 缓存命中率渲染成 `0%`；
- 阈值变色与 `extensionStatuses` 拼接是否与原需求一致。

---

### T4 · 最小扩展运行时 `ExtensionRunner` 核心（纯内存注册与聚合）

> 先做纯内存核心（不含文件动态 import 加载器），正好给 TUI 的「插件状态 / `/plugins` 面板 / `pi.setStatus`」提供真实数据源。文件加载器后续单独加一个小任务即可。

- **白名单**：只准新建 `packages/cli/src/extensions/runner.ts` 与 `packages/cli/src/extensions/runner.test.ts`，禁止改任何已有文件，禁止引入第三方依赖。
- **硬验收**：`bun test packages/cli/src/extensions/runner.test.ts && bun run typecheck`

复制执行：

```bash
cd /Users/belos/code/personal/kern

bun run cli \
  --base-url http://127.0.0.1:1234/v1 \
  --model qwen/qwen4-35b-a3b \
  --no-api-key \
  --thinking --show-tools \
  --max-turns 20 \
  --cwd /Users/belos/code/personal/kern \
  -p '你是 TypeScript 工程师。任务：实现最小内存版 ExtensionRunner（只做扩展注册、工具聚合、before_tool_call 拦截聚合和状态栏 setStatus，不做文件加载），只允许创建以下 2 个文件，禁止修改其他文件、禁止改 packages/agent 或 packages/ai、禁止引第三方依赖：
1. packages/cli/src/extensions/runner.ts
2. packages/cli/src/extensions/runner.test.ts

先用 read 工具读 packages/agent/src/types.ts 了解 AgentTool 类型（import type { AgentTool } from "@kern/agent"）。严格按以下契约实现并导出（字段名和签名保持一致）：
export type BeforeToolHandlerResult = { block?: boolean; reason?: string; terminate?: boolean } | undefined
export type BeforeToolHandler = (input: { toolCallId: string; toolName: string; args: unknown }) => Promise<BeforeToolHandlerResult> | BeforeToolHandlerResult
export interface ExtensionAPI {
  registerTool(tool: AgentTool): void
  onBeforeToolCall(handler: BeforeToolHandler): void
  setStatus(key: string, text: string | undefined): void
}
export type ExtensionFactory = (api: ExtensionAPI) => void | Promise<void>
export interface ExtensionInput { name: string; source?: string; factory: ExtensionFactory }
export interface LoadedExtensionInfo { name: string; source: string; toolNames: string[] }

export class ExtensionRunner {
  constructor(options?: { onChange?: (runner: ExtensionRunner) => void })
  async load(extensions: ExtensionInput[]): Promise<void>
  getLoadedExtensions(): LoadedExtensionInfo[]
  getStatuses(): Array<{ key: string; text: string }>
  getTools(): AgentTool[]
  async runBeforeToolCall(input: { toolCallId: string; toolName: string; args: unknown }): Promise<{ block: true; reason: string; terminate?: boolean } | undefined>
}

实现规则：
- load 按数组顺序逐个 await item.factory(apiForThisExtension)：给每个扩展的 api.registerTool 把工具 push 进该扩展的私有工具数组；onBeforeToolCall 把 handler push 进该扩展的 handler 数组；setStatus(key, text) 更新全局 statuses Map（text === undefined 时删除该 key，否则设置字符串），然后调用 options.onChange?.(this)。
- load 完成后记录元数据，getLoadedExtensions() 按 load 顺序返回 { name, source: item.source ?? "inline", toolNames: 该扩展注册的所有工具 name 数组 }（返回新数组避免外部改内部状态）。
- getTools() 返回所有扩展注册工具的拼接数组（按注册顺序）。
- getStatuses() 返回 statuses Map 按 key 字典序排序后的 { key, text } 数组。
- runBeforeToolCall 按扩展 load 顺序、扩展内 handler 注册顺序逐个 await 执行；若某个 handler 返回非空对象且 .block === true，立即短路返回 { block: true, reason: r.reason ?? "被扩展拦截", ...(r.terminate !== undefined ? { terminate: r.terminate } : {}) }，后面的 handler 不再执行；全部执行完没有 block 则返回 undefined。
- 测试覆盖：多个扩展工具按顺序聚合；第一个 block 短路且后一个 handler 计数为 0（不被调用）；没有拦截时返回 undefined；setStatus 设置与传 undefined 删除，且 getStatuses 按键排序；每次 setStatus 触发 onChange；getLoadedExtensions 返回正确的 name/source/toolNames。运行 bun test packages/cli/src/extensions/runner.test.ts 确认全部通过。

代码风格硬约束：单引号、无分号、禁止尾逗号（trailingComma: none）、相对 import 显式带 .ts 或 .tsx 后缀（如 "./adapter.ts"）；文件写完后必须先运行 bun run format，再运行指定测试，最后运行 bun run check（含 typecheck/lint/format:check/test）全部通过才算完成'
```

**跑完自检**：

```bash
bun test packages/cli/src/extensions/runner.test.ts && bun run typecheck
git status --short
```

**Review 点（对我说「Review T4」）**：
- `setStatus` 删除语义与 `onChange` 通知时机是否正确（无关 set 不触发多余重绘？以后 TUI 看频率）；
- `runBeforeToolCall` 短路顺序是否严格按注册顺序、`terminate` 字段是否按需透传。

---

### T5 · `<EditorInput>` 输入框组件（本地 Qwen 写）

- **白名单**：新建 `packages/tui/src/components/editor-input.tsx` 与 `packages/tui/src/components/editor-input.test.tsx`；只在 `packages/tui/src/index.ts` 末尾追加一行导出。
- **硬验收**：`bun test packages/tui/src/components/editor-input.test.tsx && bun run typecheck`

复制执行：

```bash
cd /Users/belos/code/personal/kern

bun run cli \
  --base-url http://127.0.0.1:1234/v1 \
  --model qwen/qwen4-35b-a3b \
  --no-api-key \
  --thinking --show-tools \
  --max-turns 18 \
  --cwd /Users/belos/code/personal/kern \
  -p '你是 React Ink 工程师。任务：实现底部单行输入框组件，严格限制文件范围：
1. 新建 packages/tui/src/components/editor-input.tsx
2. 新建 packages/tui/src/components/editor-input.test.tsx
3. 只允许在 packages/tui/src/index.ts 末尾追加一行 export { EditorInput } from "./components/editor-input.tsx"，不改 index.ts 其他行，不改其他文件，不引新依赖（只能用已安装的 react 和 ink）。

精确契约：
export interface EditorInputProps {
  disabled?: boolean // 为 true 时不响应按键输入（模型运行中需要拦截由上层处理或忽略）
  history?: string[] // 按时间顺序的历史输入
  placeholder?: string // 默认为 输入消息，回车发送（运行中回车插话，Esc 中断）
  onSubmit: (text: string) => void
}
export function EditorInput(props: EditorInputProps)

行为规则（使用 ink 的 useInput 与 useState）：
- 维护内部输入字符串 value（初始 ""）与历史游标 historyIndex（初始 -1 表示当前未翻历史）。
- 使用 useInput((input, key) => { ... }, { isActive: props.disabled !== true })：
  · 若 key.return 为 true：trim 后的 value 非空时调用 props.onSubmit(trim 后的 value)，然后清空 value 并把 historyIndex 重置为 -1；value trim 后为空时不调用 onSubmit。
  · 若 key.backspace 或 key.delete 为 true：去掉 value 最后一个字符。
  · 若 key.upArrow 为 true 且 props.history 非空：在 history 里往上翻（historyIndex 为 -1 时跳到 history.length - 1，否则 Math.max(0, historyIndex - 1)），把 value 设为该历史项。
  · 若 key.downArrow 为 true：若 historyIndex >= 0，historyIndex + 1 >= history.length 时重置 historyIndex 为 -1 并清空 value，否则 historyIndex 加 1 并取对应 history 值。
  · 其余普通可打印输入（input 非空且不以控制字符开头）直接拼到 value 末尾。
- 渲染：<Box borderStyle="round" borderColor={props.disabled ? "gray" : "cyan"} paddingX={1}><Text color={props.disabled ? "gray" : "green"}>❯ </Text><Text>{props.valueDisplay ?? ...}</Text></Box> 不需要 valueDisplay 字段——直接渲染 value，当 value 为空且 props.placeholder 存在时显示 <Text dimColor>{props.placeholder}</Text>，否则显示 <Text>{value}</Text>。
- 测试用 bun:test 与 ink-testing-library 的 render，注意 ink 的 useInput 在非 TTY 模拟时依赖传入 props 或 ink-testing-library 自带 stdin（ink-testing-library 的 render 默认提供模拟 stdin，调用 app.stdin.write("abc") 发送字符、app.stdin.write("\r") 模拟回车、app.stdin.write("\u007F") 模拟删除键；注意每次 write 后等微任务 await new Promise(r => setTimeout(r, 10)) 再读状态或断言 onSubmit 调用记录）。用测试断言：输入 abc 后回车触发 onSubmit("abc") 一次；纯空格回车不触发 onSubmit；空输入不触发。运行 bun test packages/tui/src/components/editor-input.test.tsx 直到通过。

代码风格硬约束：单引号、无分号、禁止尾逗号（trailingComma: none）、相对 import 显式带 .ts 或 .tsx 后缀（如 "./adapter.ts"）；文件写完后必须先运行 bun run format，再运行指定测试，最后运行 bun run check（含 typecheck/lint/format:check/test）全部通过才算完成'
```

**跑完自检**：

```bash
bun test packages/tui/src/components/editor-input.test.tsx && bun run typecheck
git status --short
```

**Review 点（对我说「Review T5」）**：
- 输入法 / 控制键处理是否有误把方向键编码字符串拼进输入框的问题（这是我 review 时会重点测的点，`useInput` 的 `input` 参数在方向键时可能是 escape 序列残片，我会帮你看 `key.upArrow` 分支要 `return` 不要 fallthrough）；
- `history` 为空时的上下键防越界。

> 小提示：如果你按上面命令跑出来 T5 测试没通过或卡在 escape 序列处理上，**不用硬磨本地模型**，直接把当前半成品交给我说「Review T5，卡住了」，我来把它改对——这也是 dogfooding 流程的正常一环。

---

### T6 · `<App>` 外壳与 `interactive` 模式接线（建议交给我写，或本地模型草稿 + 强 review）

这一步把 `AgentSession.subscribe` → `applyAgentEvent` → `<App>` → `session.prompt / agent.steer / agent.abort` 串起来，还要处理 Ink 挂载/卸载、`streamFn` 非 TTY 回落、队列消息显示、`ExtensionRunner` 接入和 `/plugins` 弹窗，跨层耦合最多、异步闭包最容易出隐蔽 bug。**推荐你直接对我说「开工 T6，你来写」，由我按 spec-first 出方案后实现**。

如果你仍想让本地 Qwen 先出草稿（我随后重点 review），命令如下（白名单较宽，务必先 commit T0~T5 成果）：

```bash
cd /Users/belos/code/personal/kern

bun run cli \
  --base-url http://127.0.0.1:1234/v1 \
  --model qwen/qwen4-35b-a3b \
  --no-api-key \
  --thinking --show-tools \
  --max-turns 25 \
  --cwd /Users/belos/code/personal/kern \
  -p '你是 TypeScript + Ink 工程师。任务：实现交互模式外壳，先读 packages/cli/src/agent-session.ts、packages/cli/src/interactive/adapter.ts、packages/tui/src/components/chat-view.tsx 不存在则自己建、packages/tui/src/index.ts 看已有组件导出，以及 docs/upgrade/tui.md 第三、四节。
只准创建/修改以下文件：
- 新建 packages/tui/src/components/app.tsx 与 packages/tui/src/components/app.test.tsx（并在 packages/tui/src/index.ts 末尾导出 App 及 ChatView 相关组件，允许新建 packages/tui/src/components/chat-view.tsx）
- 新建 packages/cli/src/modes/interactive-mode.ts
- 修改 packages/cli/src/cli.ts（只准新增 --interactive / 默认 TTY 进入 interactive 的参数接线与 Help 文本，不改动 print/json 现有逻辑）与 packages/cli/src/index.ts（导出新函数）
禁止改 packages/agent 和 packages/ai，禁止把 @kern/cli 引入 @kern/tui（app.tsx 只能收 props 和回调，通过回调接收 AgentEvent 数据转换后的 props）。

功能要求：
1. app.tsx props 包含 blocks（用结构类型或本地定义与 cli adapter 兼容的 Block 类型）、thinkingMode（"auto" | "expand" | "hide"）、isStreaming、statusFooterProps、onSubmit(text, isSteer)、onAbort()、onExit()。渲染 ChatView 列表（thinking 块按 thinkingMode 决定 expanded：auto 时 status === "streaming" 才展开；expand 全展开；hide 时若有 thinking 块只渲染折叠行）与底部 EditorInput（disabled 由 isStreaming 决定但运行中允许输入提交 steer：onSubmit(text, isStreaming)）。使用 useInput 监听 Esc（key.escape）触发 onAbort()。使用测试覆盖 auto 模式下 streaming 展开、done 折叠，以及按 escape 调用 onAbort。
2. interactive-mode.ts 导出 runInteractiveMode(session, options)：若 !process.stdin.isTTY 直接调用 runPrintMode 回落；否则订阅 session.subscribe 事件，用 adapter 的 applyAgentEvent 维护状态并用 30ms 定时缓冲批量触发更新，使用 ink 的 render 挂载 App；监听输入回车：若 session.agent.state.isStreaming 则 session.agent.steer(userMsg) 否则 void session.prompt(text)；/thinking 切换 thinkingMode，/plugins 显示当前已加载扩展文本列表，/exit 退出；组件卸载时 unmount 并 unsubscribe。交互控制器逻辑尽量抽纯函数或用 faux AgentSession 写基础测试验证非 TTY 回落路径不挂载 Ink。
运行 bun test packages/tui/src/components/app.test.tsx 和 bun run typecheck 确保通过。'
```

**Review 点（对我说「Review T6」）**：
- `session.prompt` 返回 Promise 是否有未捕获 rejection；连续回车是否重复触发并发 prompt；
- `useEffect` 清理函数是否注销了所有订阅与定时器（内存泄漏高发区）；
- Ink `<App>` 退出时是否调用了 `useApp().exit()` / `app.unmount()` 恢复终端模式；
- `@kern/tui` 里有没有违规 `import '@kern/cli'`。

---

### T7 · 总验收与真正的「Kern 写 Kern」体验

1. 清理 T3a 的临时冒烟文件 `packages/tui/src/smoke.test.tsx`（确认其它测试已覆盖）。
2. 跑全量检查：

```bash
bun run check
```

3. 在**真实交互终端**里打开 Kern 的 TUI，用本地 Qwen 驱动，让它给 Kern 做一个小修改（例如给它自己加一个 `/stats` 斜杠命令或补一个测试）：

```bash
cd /Users/belos/code/personal/kern
bun run packages/cli/src/cli.ts --interactive \
  --base-url http://127.0.0.1:1234/v1 \
  --model qwen/qwen4-35b-a3b \
  --no-api-key
```

进入 TUI 后依次观察：
- 状态栏第 1 行的 `↑ ↓` token 是否随回合增长；本地模型 `CH` 是否显示 `CH—`（无缓存上报）；
- 状态栏第 2 行的 `扩展 N 个` 与实际加载扩展是否一致，`/plugins` 能否弹出列表；
- 思考块生成时是否流式展开、结束后是否按 `/thinking` 模式折叠；运行中再输入一句话是否作为 `steer` 插进下一轮。

4. 到这里可以叫我做一轮**整分支 Review + 复盘**（对我说「Dogfooding 总验收与复盘」）：我会看完整 `git diff main...HEAD`，评估本地 Qwen 在哪些切片上独立做对了、哪些切片需要强模型接管，把踩坑点写进 `docs/architecture.md` 与 `decisions.md`，并把 Review 后的修复总结成下一轮经验（比如给 T1/T2 的 prompt 模板改进）。

---

### 附：Review 与修改闭环怎么用

每次把单个任务交给我时，只需要发一句话，例如：

- `Review T1` —— 我会读取该切片改动、跑测试、指出问题并直接在分支上修（或给你修改清单）；
- `T1 review 过了，帮我提交并更新 tui.md 的 TODO 勾选` —— 我会按提交规范原子提交（带上对应 scope），并把 `tui.md` 总表里的 `[ ]` 改为 `[x]`；
- 依次重复 T1 → T2 → T3a → T3b → T3c → T4 → T5 → T6 → T7，就像走一条流水线。

---

### 9. 首次完整 Dogfooding 执行复盘（T0～T7 实际结果记录）

全部 TODO 已闭环完成，最终 `bun run check` **162 条测试全过**，并在真实 PTY（伪终端）里用本地 `qwen/qwen4-35b-a3b` 跑通了「状态栏显示插件状态 → `/plugins` 弹窗 → 本地模型自主调用扩展工具 `get_current_time` → `/exit` 退出码 0」的完整链路。关键数据与结论：

| 切片 | 分工方式 | 实际耗时 / 结果 | 复盘要点 |
| --- | --- | --- | --- |
| T1 `stats-provider.ts` | 本地模型自己写实现 + 测试 | 94s / 6 回合完成；逻辑 100% 对，但出现尾逗号、import 缺 `.ts` 后缀 | 暴露根 `check` 脚本没带 `format:check`、`AGENTS.md` 风格摘要缺尾逗号与 import 后缀规则。强模型补齐门禁与 `AGENTS.md` 硬约束后，T3b~T5 格式全部一次过 |
| T2 `adapter.ts` | 本地模型自己写实现 + 400 行测试 | 265s 撞 `--max-turns 20` 安全刹车（退出码 2）；**`adapter.ts` 实现本身 22 测试 + 独立脚本全过** | 小模型卡在自写长测试文件的 TS 严格类型上（`AssistantMessage` 跨包 import 错包、`noUncheckedIndexedAccess` 判空），反复修测试耗掉 13 轮，甚至用 Python 脚本绕过单点 `edit`。后续单独喂精确 TS 报错的超小任务中，本地模型 2 次 `edit` 即修好全部 3 个错误 |
| T3b / T3c（思考块 + 状态栏） | **强模型写测试契约 → 本地模型只写实现** | **65s 一次通过**，退出码 0 | 分工调整后效率质变；强模型 Review 只补了一处遗漏的嵌套 `<Text>` 阈值变色 |
| T4 `ExtensionRunner` | 强模型写测试契约 → 本地模型写实现 | **117s 一次通过**，本地模型主动跑全仓 `bun run check` 报 146 过 | 纯内存聚合逻辑干净（`#` 私有字段、短路顺序准确） |
| T5 `EditorInput` | 强模型写测试契约 → 本地模型写实现 | **67s 一次通过** | 模型严守「不改测试文件」纪律，发现测试文件本身格式不合规时主动报告而不是擅改 |
| T6 / T7 集成与验收 | 强模型写控制器、接线、视图集成与真实 PTY 测试 | 全量 162 测试 + 真实 PTY E2E 全过 | 真实 PTY 抓出单元测试测不到的 3 个 Ink 8 运行时行为（见下） |

**真实 PTY 实测抓出的三个 Ink 8 关键问题（已修进代码）**：
1. **`CI=true` 让 Ink 进入非交互模式**：开发机或沙箱环境只要带 `CI=true`，Ink 即使检测到 TTY 也不实时刷屏（只在退出时一次性输出）。`mountTuiApp` 显式传 `interactive: true` 解决。
2. **粘贴合并换行问题**：`"/plugins\r"` 一次写入时 `useInput` 收到的是 `{ input: "/plugins\r", key.return: false }`。`EditorInput` 改用 `valueRef` 镜像最新缓冲并拆分 `input` 内换行处理提交。
3. **进程退出句柄残留**：`main()` 正常 resolve 后 Bun 进程因残留流/网络句柄不自然结束；CLI 入口 `import.meta.main` 显式 `process.exit(exitCode)` 保证 TUI 退出干净利落（`main()` 函数仍返回退出码供测试）。

**核心经验（后续 dogfooding 沿用）**：
- 最优分工是 **强模型写「契约 + 严格类型正确的测试」，本地模型写「小实现」**，跨层生命周期与集成由强模型把关；
- 给本地模型派活前先把「测试写法上的 TS 陷阱（如跨包类型位置、`noUncheckedIndexedAccess`）」用现成测试文件挡掉；
- `--max-turns` 语义已改为允许跑满前 N 轮工具、在第 N+1 次工具请求时刹车（避免模型想跑最后验证命令时被拦在门外）。

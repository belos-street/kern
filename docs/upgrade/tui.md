# TUI 与交互模式升级方案

> 目标：支持在终端里多轮对话、**流式显示思考内容与正式回答**、查看工具折叠卡片、中途插话（steer/followUp）、Esc 中断，以及底部状态栏实时展示**已加载扩展 / 工具、Token 用量、缓存命中率、上下文占比**。
> 架构红线：**TUI 不进 `agent` / `ai`，不把 `Agent` 改成 TUI 专用形态**。`agent` 输出 `AgentEvent`，TUI 只订阅事件并调用 `session.prompt` / `agent.steer` / `agent.followUp` / `agent.abort`。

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

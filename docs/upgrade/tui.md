# TUI 与交互模式升级方案

> 目标：像 PI 一样支持直接在终端里对话、流式看打字、看工具折叠卡片、中途插话和按 Esc 中断。
> 原则：**TUI 不进 `agent` / `ai`，也不把 `Agent` 改成 TUI 专用形态**。`agent` 输出 `AgentEvent`，TUI 只订阅事件并调 `session.prompt / agent.steer / agent.abort`。

## 一、包怎么放（Monorepo）

参考 PI 的 `packages/tui`（纯终端库）与 `packages/coding-agent`（交互逻辑）分工：

```
packages/tui (新包 @kern/tui)
  职责：纯终端原语 —— 按键解析、ANSI 光标控制、文本折行、Box 组件、差分重绘缓冲区
  依赖：无第三方运行时依赖（只用 Bun + 字符串）
  ↓ 被依赖
packages/cli
  新增 src/modes/interactive-mode.ts：订阅 AgentSession 事件 → 更新界面状态 → 调用 @kern/tui 渲染
  新增 src/keybindings.ts、slash-commands.ts（对接扩展的 registerCommand）
```

为什么拆开？`@kern/tui` 可独立测试（输入一组按键序列/渲染指令，断言输出字符串或终端网格快照，不需要跑模型），而且 `cli` 删掉交互模式也不影响 `@kern/tui` 被别的项目复用。

## 二、技术选型对比（三角对比）

| 方案 | 原理 | 优点 | 缺点 | 建议 |
| --- | --- | --- | --- | --- |
| **自研极简行重绘**（推荐起步） | `process.stdin.setRawMode(true)` 读按键；底部输入区固定用 `\r` + `\x1b[K` 清行重画，已完成的历史消息直接 `console.log` 滚上去 | 不到 300 行就能跑，完全看得懂渲染原理，0 依赖 | 多行输入、跨行光标移动要自己处理转义序列 | **M5a 第一步就做这个** |
| **自研差分网格（类 PI pi-tui）** | 维护「上一帧字符网格」与「当前帧字符网格」，只把变化的单元格位置输出 ANSI 移动光标 | 复杂布局（侧栏/预览/状态栏）不闪烁，支持任意覆盖重绘 | 代码量约 1~2k 行，边界情况（宽字符 emoji/中文宽度、换行）多 | M5b 再升级到这里 |
| **Ink（React for CLI）** | React 组件树 + Yoga flex 布局，每次 state 变更重渲染 | 写 UI 心智简单 | 引入 react/ink 大量依赖、与「零运行时依赖」冲突，流式高频更新要 throttle，违背学习渲染机制的初衷 | 不推荐用于本学习项目 |

> 中文宽字符注意：一个汉字占终端 2 列（`charWidth` 用简单正则判断 CJK 区间宽度为 2 即可），否则光标定位会错位。

## 三、交互状态机与事件映射

### 用户输入行为

| 场景 | 行为 | 调用的接口 |
| --- | --- | --- |
| 空闲时回车 | 发送新 prompt 到当前会话 | `session.prompt(text)` |
| 运行中（`isStreaming`）回车，普通文本 | 作为 **steering** 排入，当前助手回合结束后注入 | `session.agent.steer(userMsg)` |
| 运行中回车，按 `Alt+Enter`（或 `/queue` 前缀） | 作为 **followUp** 排入，本轮彻底结束后才执行 | `session.agent.followUp(userMsg)` |
| 按 `Esc`（或空闲/运行时两次 `Ctrl+C`） | 中断当前模型请求与正在跑的 bash | `session.abort()` |
| 输入 `/` 开头 | 交给 slash command 分发（`/model`、`/new`、`/compact`、`/skill:x`、扩展注册的命令） | `commandRegistry.execute(...)` |

### AgentEvent → 屏幕渲染

| 事件 | 界面反应 |
| --- | --- |
| `message_start`（user） | 打印一段带左边框或颜色前缀的用户消息块 |
| `message_update`（`text_delta`） | 把 `delta` 追加进「正在生长的助手消息块」，重绘该区域（或流式直接 append 文本） |
| `message_update`（`thinking_delta`） | 用暗色/灰色显示思考过程，可折叠 |
| `tool_execution_start` | 打印 `▸ toolName(参数摘要)`（如 `▸ bash(command: "ls -la")`），参数太长截断到一行 |
| `tool_execution_update` | 可选：更新该工具块的状态提示（例如 bash 流式输出前几行） |
| `tool_execution_end` | 显示结果摘要（首行 / 行数 / 耗时 `durationMs`）与颜色状态（绿正常 / 红 `isError`），长输出默认折叠成「… 按 Ctrl+O 展开」 |
| `turn_end` | 结束当前消息块的视觉分段 |
| `agent_end` | 恢复输入框可发送状态（或显示队列中还有几条消息待处理），刷新底部状态栏 token 数 |

### 底部固定输入框怎么做（极简版）

把终端逻辑切成「滚动历史区（stdout 直接打印）」+「底部 1~N 行输入区（光标上移重绘）」：

1. 开始渲染一帧时，用 `\x1b[<n>A`（光标上移 n 行）+ `\x1b[J`（清到屏幕末尾）清掉旧的底部输入区。
2. 打印更新后的输入区内容（如提示符 `❯ ` + 当前 buffer + 底部一行状态栏 `model · turn 2 · Ctrl+C 退出`），把光标停在输入位置。
3. 收到新的历史输出（助手文字/工具卡片）前，先清掉底部输入区，把历史文本 `write` 上去，再重画底部输入区。
4. 用一把简单的 `renderScheduled` 微任务标记合并同一 tick 的高频 delta（一帧最多画一次），避免每个 SSE chunk 都全量清屏导致闪烁。

## 四、非 TUI 环境兜底与测试

- 如果 `process.stdin.isTTY` 为 false（管道输入），自动回落到现有 `runPrintMode`，支持 `git diff | kern "review 这段"`。
- **TUI 测试不依赖肉眼**：`@kern/tui` 提供 `createScreen(width, height)` 虚拟屏幕缓冲，测试直接调用组件 render 后断言字符矩阵；交互控制器用 faux provider 注入脚本响应，断言按键后 `steer` 被调、Esc 后 `abort` 被调。

## 五、分阶段落地

- **阶段 1（M5a，推荐先做）**：约 300 行极简 REPL（readline 风格输入行 + 直接 stdout 打印流式文本与工具摘要 + Esc 中断 + steer/followUp + `/model` `/new` `/exit`）。先享受能日常用的交互体验。
- **阶段 2（M5b）**：引入 `@kern/tui` 的固定底部输入框与工具折叠块、历史展开键位、模型选择器（交互列表 ↑↓ 选择）。
- **阶段 3（可选，远期）**：差分渲染 buffer、主题配色、自定义消息渲染器（开放给扩展 `pi.registerMessageRenderer`）。

# Tasks: Kern 1.0 必须功能

> change-id：`20261231-kern-1.0` · 状态：已完成（已打 tag `v1.0.0`）

- [x] T1 扩展系统精简版：`extensions/types.ts`、`runner.ts` 事件聚合（before/after/context/session_start/turn_end/agent_end）、`appendEntry`/`appendSystemPrompt`/`confirm`、重名工具校验；`loader.ts` 透传选项；CLI hooks 聚合与事件转发；`protect-env` 示例。
- [x] T2 交互确认：`InteractiveController.confirm/resolveConfirm` 与 confirm 视图状态；TUI `App` 确认浮层与按键；CLI interactive 绑定 runner confirm。
- [x] T3 新包 `@kern/tools`：glob / ls / grep / web_fetch（htmlToText 纯函数）/ todo_write + TodoStore；CLI 默认接线、todo custom entry 读写与 prompt 注入；测试。
- [x] T4 Skills：`skills-format.ts` 纯函数（frontmatter 解析 / 技能清单渲染 / `/skill:` 展开，dogfood 实现并 review）；`skills.ts` 发现与 CLI prompt 接入、TUI/print `/skill:` 预处理；测试。
- [x] T5 TUI Markdown：`state/markdown.ts` 纯函数（dogfood 实现并 review）+ `components/markdown-text.tsx` + `ChatView` 接入；测试。
- [x] T6 新包 `@kern/mcp`：stdio JSON-RPC 客户端 + AgentTool 适配 + fixture 测试；CLI `.kern/mcp.json` 加载、warnings、退出清理；CLI 集成测试。
- [x] T7 SDK 导出整理与 README 用法片段；根 tsconfig / package.json 依赖更新（`bun install`）。
- [x] T8 全量验证与文档/版本收尾：`bun run format` / `format:check` / `check`、`eval:validate`、mock eval、基线重跑；更新架构/README/release/change 归档；六个包版本号 `1.0.0`（已提交 `1760248`，已打 tag `v1.0.0`）。

> Review / 验证记录：
> - Dogfood 切片（强模型测试契约 + Kern + OpenCode Go 实现 + 人工 review）：`packages/tui/src/state/markdown.ts`（10 pass，48s）、`packages/cli/src/skills-format.ts`（9 pass，17s）、`packages/tools/src/html-to-text.ts`（5 pass，73s）；实现符合测试契约，未改测试。
> - 其余跨层 / 包脚手架 / 异步控制器 / MCP / TUI 接线由强模型直接实现；新增工具、MCP、Skills、扩展 hooks、confirm、Markdown 单测与 CLI 集成测试。
> - `bun run check`：**415 pass / 0 fail**（56 files），typecheck / lint / format:check 全绿；`eval:validate` 16 tasks。
> - KernBench：`--mock` 2/2；干净提交 `1760248`（`kernDirty=false`）重跑 `--split all` 16/16（pass@1=100%，dev 13/13 + holdout 3/3，真实模型 14/14 + mock reliability 2/2，skipped=0，0 safetyViolations），已更新 `evals/baselines/kernbench-v0-deepseek-v4.1-flash.json`（run `20261231051433-deepseek-v4.1-flash`）。

> Review 修订（REVIEW-1.0.md）：已修复 9 个 P1（agentLoop 异常闭合、afterToolCall/孤儿 toolCall 配对、自动压缩 abort、confirm 与 abort 联动、bash 进程组与流式输出、MCP close 超时与启动清理、--continue 空壳会话、Markdown 开关）与主要 P2（Provider 同步 throw / tool_calls 合并 / 回放过滤、schema 原型链与 enum、compact streamFn 超时、todo 动态 prompt、非 TTY 回落与 max-turns、open/buildMessages 预验证、session_start 时序、protect-env 规则、grep/web_fetch 边界、MCP schema 降级与冲突跳过、nbsp 与测试补强、spec-first 脚本校验）。详细说明见回复。

> Review 复核修订（第 2 轮）：修复扩展 factory `appendEntry` 在真实会话创建前写入临时内存会话被丢弃（改为 pending 队列并在最终 SessionManager 就绪后按序回放）；TUI 先 mount 再 `onControllerReady`/`session_start`，避免扩展启动 confirm 死锁；`agentLoop`/`agentLoopContinue` 中途失败时 `agent_end.messages` 保留此前已产出消息；`bash` 超时/abort 后 SIGKILL 兜底不再被 `finally` 取消，可清理忽略 SIGTERM 的孙进程；`compact` 取消改为显式 `CompactionAbortedError`（不再靠 message 正则），超时仍按超时错误透传；`check-spec-first.mjs` change-id 正则支持点号（`20261231-kern-1.0`）并补脚本自测；文档残留同步。

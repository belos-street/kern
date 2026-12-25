---
name: layer-boundaries
description: Kern 专属架构红线：三层单向依赖、扩展与 TUI 不污染内核、文档目录统一为 docs/、协议变更同步文档
alwaysApply: true
---

# Kern 架构红线（项目专属）

本项目模仿 [PI](https://github.com/earendil-works/pi) 的极简三层架构，以下约束优先于「方便加代码」。

## 一、包依赖单向（monorepo 不可逆向引用）

```
@kern/cli  →  @kern/agent  →  @kern/ai
@kern/cli  →  @kern/tui   （@kern/tui 是纯视图包，不 import @kern/cli）
```

1. `@kern/ai`（`packages/ai`）：
   - 只负责消息类型、`AssistantMessageEvent`、`EventStream`、`Models`、Provider 适配与参数校验；
   - **禁止** import `@kern/agent` 或 `@kern/cli`，不出现「工具执行循环」「会话文件」「终端渲染」代码。
2. `@kern/agent`（`packages/agent`）：
   - 只负责 `Agent` 状态机、`agentLoop`、`AgentEvent`、steer/followUp 队列、工具调度与少量函数式 hooks；
   - **禁止** import `@kern/cli`，不感知 `SessionManager`、内置工具实现、`process.stdout` 渲染或 CLI 参数。
3. `@kern/cli`（`packages/cli`）与 `@kern/tui`（`packages/tui`）及插件包：
   - `@kern/cli` 负责 harness 组装（会话持久化、system prompt、工具集、交互控制器与 `ExtensionRunner` 扩展宿主）；
   - `@kern/tui` 是纯视图包（React Ink 组件 + `mountTuiApp` 封装），**只收 props 与回调**，禁止 import `@kern/cli`；`ink` / `react` 运行时依赖只允许出现在 `@kern/tui`，`ai` / `agent` 保持 0 运行时依赖；
   - TUI、extensions、MCP 等扩展能力**只能加在 `cli` 或独立 workspace 包**，禁止放进 `agent` 或 `ai`。

## 二、内核极简与「不污染」原则

- **不在 `agentLoop` 里加插件注册表 / 洋葱中间件系统**（旧 v0.1 钩子内核已归档在 `archive/v0.1-draft`，不要搬回来）；
- 循环上的扩展缝优先用已有的函数式回调组合（`beforeToolCall`、`afterToolCall`、`transformContext`、`convertToLlm`、`getSteeringMessages`、`getFollowUpMessages`）在外层组合；
- 只有出现「外层组合实现不了、且确实是循环语义本身」的需求时，才允许给 `AgentLoopConfig` 增加可选字段，且**必须向后兼容、带测试、更新 `docs/architecture.md`**。
- 运行时依赖默认保持 0（仅内置 / Bun API），引入新依赖须说明理由并单独提交。

## 三、目录与文档约定

- 项目文档唯一根目录是 **`docs/`**（**不是** `doc/`）。当前结构：
  - `docs/architecture.md` + `docs/assets/*.svg`：当前实现的架构事实（变了就同步改）；
  - `docs/teaching/`：小白 HTML 教程与配套示例；
  - `docs/upgrade/`：后续升级路线与方案（TUI、插件系统等）；
  - `docs/changes/`：按 change-id 归档的当次变更文档；
  - `docs/templates/`：变更文档等模板。
- 旧 v0.1 代码与设计只存在于分支 `archive/v0.1-draft`，不在 `main` 新建兼容残留。

## 四、协议同步

修改 `AssistantMessageEvent`、`AgentEvent`、工具结果结构、`SessionEntry` 字段或 CLI 参数时，必须同步更新：

- 对应单元测试 / 回归测试；
- `docs/architecture.md`；
- 受影响的教程章节（`docs/teaching/`）或 README（如影响入门用法）。

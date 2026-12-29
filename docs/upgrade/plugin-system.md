# 插件 / 扩展系统设计方案（Extensions）

> 目标：像 PI 一样支持「用 TypeScript 文件给 agent 加能力」，但**不在 `agent` 内核里加插件系统**。
> 核心手法一句话：**插件住在 `cli`（harness）层，由 `ExtensionRunner` 把 N 个插件的 handler 聚合成传给 `Agent` 的 4~6 个回调函数。**
> **现状差距（2026-12-27）**：当前代码只有最小版 `ExtensionRunner`（`packages/cli/src/extensions/runner.ts`），API 为 `registerTool` / `onBeforeToolCall` / `setStatus`，handler 入参是 `{ toolCallId, toolName, args }`，尚无 `types.ts`、`on(event)`、`registerCommand`、`appendEntry`、`appendSystemPrompt`、`ctx.confirm`、`after_tool_call` / `context` 聚合与 `session_start`。CLI 已有 `--extension` 与 `--trust-project-extensions`（项目 `.kern/extensions` 默认不自动加载），尚无 `-e` 短参、`--no-extensions` 与 builtin extensions。本文描述 M4b 目标设计，落地前按差距补 change spec。
> **施工切片**：P3-A（A1~A8）的依赖、规模、执行建议与验收要点见 [p3-breakdown.md](./p3-breakdown.md)。

## 一、为什么不用旧草案的「内核插件协议 + 洋葱管线」

| 维度 | 旧 v0.1（见分支 `archive/v0.1-draft`） | PI 的 Extensions（本方案对齐） |
| --- | --- | --- |
| 插件挂载位置 | `KernelPlugin.setup` 往内核注册 hook，内核 `topoSort` 排依赖 | `ExtensionFactory` 拿到 `pi: ExtensionAPI`，调 `pi.on` / `pi.registerTool` 注册 |
| 循环里的机制 | 核心 `hooks.ts` 有 200+ 行 `composeStream` / `pipeTool` / `observe` 管线与 `ServiceRegistry` | 核心循环**没有插件概念**，只认 `beforeToolCall` 等普通回调与 `AgentEvent` 发射 |
| 工具注入 | 通过 metadata / 钩子改写 config | `pi.registerTool()` 直接往活动工具集加 `AgentTool` |
| 新增工具执行方式 | 绕过原函数组装链 | 每个插件 handler 返回小结构（`{ block: true }` 等），Runner 负责合并 |

PI 的选择更好理解：内核接口小到 1 屏能读完，「扩展能做什么」取决于 `ExtensionAPI` 暴露多少方法，而不是内核管线有多少插槽。

## 二、放哪个包？（Monorepo 归属）

- **运行时加载器**：放在 `packages/cli/src/extensions/` 下（与 PI 把 `ExtensionRunner` 放在 `packages/coding-agent/src/core/extensions/` 完全一致）：
  - `types.ts`：`ExtensionFactory`、`ExtensionAPI`、`Extension`（已注册内容聚合结果）与各事件类型；
  - `runner.ts`：`ExtensionRunner` —— 保存注册表、执行生命周期事件、把各插件 handler 合成 `AgentOptions` 的 hooks；
  - `loader.ts`：`discoverExtensions(paths)` —— 支持显式 `-e ./my-ext.ts` 路径 + 目录自动发现（`~/.kern/agent/extensions/*.ts`、项目 `.kern/extensions/*.ts`）。Bun 原生直接 `await import(绝对路径)` 加载 `.ts`，**不需要编译步骤，也不需要 jiti/esbuild**（这里动态 `import()` 是运行时插件加载的本质需求，属于合理例外）。注意：为避免在陌生仓库执行任意 TS 代码，当前实现已把项目内 `.kern/extensions/*.ts` 自动发现改为**默认关闭**，需要显式 `--trust-project-extensions` 才加载；显式 `--extension` 始终允许。
- **第三方 / 独立插件包**：在 monorepo 里可放 `packages/plugins/<name>/`（注意根 `workspaces` 目前写的是 `"packages/*"`，若要支持二级目录可改成 `"packages/*"` + `"packages/plugins/*"`，或平铺 `packages/plugin-approval` 更简单——推荐平铺 `packages/plugin-approval`，不动 `workspaces` glob）。

## 三、Extension API 最小设计（M4b 范围）

```ts
import type { AgentEvent, AgentTool, AgentToolResult, TextContent } from '@kern/agent'

/** 扩展工厂：一个 TS 文件默认导出一个函数即可 */
export type ExtensionFactory = (pi: ExtensionAPI) => void | Promise<void>

export interface ExtensionAPI {
  /** 订阅生命周期事件；返回注销函数（可选） */
  on(event: ExtensionEventName, handler: ExtensionHandler): void

  /** 注册一个模型可调用的工具（自动加进当前 Agent 的 tools） */
  registerTool(tool: AgentTool): void

  /** 注册斜杠命令（交互模式 / 后续 TUI 用；print 模式忽略） */
  registerCommand(name: string, options: { description: string; handler: (args: string, ctx: ExtensionContext) => Promise<void> | void }): void

  /** 追加会话自定义持久化 entry（不进 LLM 上下文） */
  appendEntry(customType: string, data: unknown): void

  /** 在系统提示词末尾追加一段说明（聚合到 systemPrompt） */
  appendSystemPrompt(text: string): void
}

/** 传给 handler 的上下文：只暴露安全的最小面 */
export interface ExtensionContext {
  cwd: string
  /** 读取当前模型消息快照 */
  messages: () => readonly import('@kern/agent').AgentMessage[]
  /** 给当前运行注入一条用户引导消息（复用 Agent.steer） */
  steer: (text: string) => void
  /** 向用户提问确认（TUI 模式弹框；print 模式可配置成默认允许/拒绝） */
  confirm?: (title: string, detail: string) => Promise<boolean>
}
```

### 加载、注册与异常契约（实现前必须定死）

- **加载与注册时序**：`load factories` → 收集 `tools` / `systemPrompt` / `commands` → 构建 systemPrompt 与 `AgentSession` → emit `session_start`。`appendSystemPrompt` 必须在构建 systemPrompt 前收集；`registerTool` 若发生在 Agent 构造后需同步更新 `agent.state.tools`。
- **handler 异常隔离**：扩展是第三方代码，Runner 统一 catch，不能依赖内核偶然行为。`before_tool_call` 异常按 **fail-closed**（返回 `{ block: true, reason }`）；`after_tool_call` / `context` / `agent_end` / `turn_end` 等异常按 **fail-open**（记录并跳过该扩展，不终止整轮 run）。
- **使用校验后的参数**：`before_tool_call` 应使用校验后的 `args`，不要用原始 `toolCall.arguments`；路径保护对 `write` / `edit` 用规范化路径校验；`bash` 命令字符串匹配不是安全边界，真实安全靠审批或沙箱。
- **工具重名**：扩展与内置工具或扩展之间重名时，在加载阶段显式报错并跳过/拒绝，禁止静默覆盖。
- **context 管线顺序**：`transformContext`（compaction 重建 + 扩展 context 变换）→ `filterReplayableMessages` → 自定义 `convertToLlm`；扩展不得原地修改共享消息数组，需复制后再改。
- **`CustomEntry` 依赖**：`appendEntry` 依赖 `session-compaction.md` 的 `custom` entry 类型与读接口（建议 `SessionManager.getCustomEntries(customType?)` 并在 `ExtensionContext` 暴露只读查询），排在 M5b 之后。

### 支持的事件与返回约定（Runner 负责聚合）

| 事件名 | 触发时机 | 返回值与聚合规则（Runner 内部实现） |
| --- | --- | --- |
| `session_start` | Session 创建 / 扩展加载完成时 | 返回值忽略；扩展在这里初始化或 `registerTool` |
| `before_tool_call` | 每次工具参数校验后、执行前 | 顺序执行；任一 handler 返回 `{ block: true }` → 立即停止并拦截，reason 合并或取第一个（返回 `{ reason, terminate? }`） |
| `after_tool_call` | 工具执行结束后 | 顺序执行，前一个的输出作为下一个的输入（串行管道覆盖字段） |
| `context` | 每次请求模型前 | 顺序执行 `messages` 变换（扩展裁剪旧消息 / 注入 RAG 片段），最后合并进 `transformContext` |
| `agent_end` | 一轮 run 结束 | 顺序执行（适合自动 git 快照、日志落盘） |
| `turn_end` | 每个 turn 结束时 | 顺序执行（`await Promise.all` 亦可，但顺序执行结果可预期） |

**关键发现**：这张表映射到 `AgentOptions` 就是：

```ts
const agent = new Agent({
  initialState: { systemPrompt, model, tools, messages },
  streamFn,
  beforeToolCall: runner.makeBeforeToolCall(),   // 串行跑所有 before_tool_call handler，遇到 block 短路
  afterToolCall: runner.makeAfterToolCall(),     // 串联合并 override
  transformContext: runner.makeTransformContext() // 串联所有 context handler
})
// 另外用 session.subscribe() 把 AgentEvent 转发给 on('agent_end' | 'turn_end') 的 handler
```

看到没有：**一行 `packages/agent` 的代码都不用改**。

## 四、一个完整可运行的扩展示例（未来插件长这样）

保护 `.env` 不被覆盖，并在写文件前询问用户（如果宿主提供 `confirm`）：

```ts
// examples/extensions/protect-env.ts（放在扩展目录里，由 kern -e ./protect-env.ts 加载）
import type { ExtensionFactory } from '../../src/extensions/types.ts' // 实际按发布包名 import

const protectEnv: ExtensionFactory = (pi) => {
  pi.appendSystemPrompt('安全规则：禁止修改或读取项目里的 .env 密钥文件。')

  pi.on('before_tool_call', (event, ctx) => {
    const { toolName, args } = event
    if (toolName !== 'write' && toolName !== 'edit' && toolName !== 'bash') return

    // 使用校验后的 args；write/edit 应对规范化路径检查，bash 字符串匹配不是安全边界（真实安全靠审批/沙箱）
    const text = JSON.stringify(args ?? {})
    if (text.includes('.env')) {
      return { block: true, reason: '扩展 protect-env 已拦截：禁止修改 .env 相关文件。' }
    }
  })
}

export default protectEnv
```

对应的审批扩展思路（交互模式启用）：在 `before_tool_call` 里对 `bash` / `write` / `edit` 调用 `await ctx.confirm('执行命令？', cmd)`，返回 `false` 就 `{ block: true }`；「本次会话都允许」状态保存在插件闭包里的 `Set<string>`（退出即失效，不用持久化，天然安全）。

## 五、内置但可替换（Builtin Extensions）

PI 的一个重要技巧：把 CLI 的一些非核心能力做成「默认加载的 builtin extension」（例如 `mcp`、`codemode`），用户可以通过 `-builtin:mcp` 关掉，或者写同名扩展替换掉。我们也照这个思路：

- 在 `cli` 里把 MCP 支持、Todo 工具、Git checkpoint 做成**默认开启的内置扩展**（或 `--no-extensions` 关闭）；
- 不开插件时核心 4 工具（read/write/edit/bash）照样完整工作；
- 验收标准里写一条「删掉某个插件文件 / 关闭开关，其它测试照常通过」来保证没有隐式耦合。

## 六、落地任务拆解建议（M4b）

1. 在 `packages/cli/src/extensions/` 写 `types.ts`、`runner.ts`、`loader.ts`（约 250~350 行总量）。
2. `AgentSession` 构造函数增加可选参数 `extensions?: ExtensionFactory[]`，在构造末尾跑 `session_start`；把 `runner` 的 hooks 传给 `Agent`（注意：当用户自己传了 `agentOptions.beforeToolCall` 时，和 Runner 的聚合结果按顺序串联）。
3. CLI 加 `-e, --extension <path>`（可重复）、`--trust-project-extensions`（项目 `.kern/extensions` 自动加载默认关闭，仅显式开启）和 `--no-extensions` 参数。
4. 写测试：
   - 两个扩展都注册同名/不同名工具；
   - 扩展 A 在 `before_tool_call` 允许、扩展 B 拦截时，B 的 block 生效且工具没执行；
   - 多个 `context` 变换按顺序串联；
   - 禁用扩展后行为与第一版完全一致。
5. 同步更新 `docs/architecture.md` 与 HTML 教程加一节「用扩展给 Agent 加能力」。

> 动手实现前请按 `spec-first` 在 `docs/changes/<change-id>/` 写三层文档确认。

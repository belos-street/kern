# Design: 启动时模型切换与思考参数（CLI / TUI）

> change-id：`20261227-cli-startup-model-options` · 日期：`2026-12-27`

## 技术设计

### 1. `@kern/ai`：思考强度协议与请求体

`packages/ai/src/types.ts`：

```ts
export type ReasoningEffort = 'off' | 'low' | 'medium' | 'high' | 'xhigh'

export interface StreamOptions {
  signal?: AbortSignal
  apiKey?: string
  maxTokens?: number
  temperature?: number
  reasoningEffort?: ReasoningEffort
}
```

`packages/ai/src/providers/openai-compatible.ts` 的 `streamOpenAICompletions`：

- `if (options?.reasoningEffort !== undefined) requestBody.reasoning_effort = options.reasoningEffort`
- 未设置时不写该字段，保持现有请求体兼容。
- 说明：`reasoning_effort` 是 OpenAI-compatible 端点常见的透传字段；LM Studio 实测支持（Qwen4 支持 `off/low/high/xhigh`，`medium` 会告警并退回默认 `on/high`）；其他云端端点是否生效由服务端决定，本层只做透传，不做模型特判。

### 2. `@kern/cli`：启动参数与优先级

`CliArgs` 新增：

- `local: boolean`
- `reasoningEffort?: ReasoningEffort`

参数解析：

- `--local`：切换本地模型预设。
- `--reasoning-effort <level>`：校验为 `off|low|medium|high|xhigh` 之一，否则抛错 `Invalid --reasoning-effort "..."`。
- 环境变量 `KERN_REASONING_EFFORT`：仅在未传 CLI 参数时读取，同样校验；非法值报错退出 1。

连接配置解析（新增纯函数便于测试，放在 `packages/cli/src/model-config.ts` 或 `cli.ts` 内）：

```ts
resolveConnectionConfig(args, env): { modelId, baseUrl, apiKey }
```

- 非 `--local`：完全保持现有逻辑（`--model` > `KERN_MODEL` > `DEFAULT_MODEL` > `gpt-4o-mini`；`--base-url` > `KERN_BASE_URL` > `OPENAI_BASE_URL` > OpenAI 默认；API Key 支持 `--no-api-key` 阻断）。
- `--local`：
  - `modelId = args.model ?? env.LOCAL_MODEL ?? 'qwen/qwen4-35b-a3b'`
  - `baseUrl = args.baseUrl ?? env.LOCAL_BASE_URL ?? 'http://127.0.0.1:1234/v1'`
  - `apiKey = args.noApiKey ? '' : (args.apiKey ?? env.KERN_API_KEY ?? '')`（**不读取 `OPENAI_API_KEY`**，避免把云端 Key 发给 localhost）
  - 显式 `--model` / `--base-url` / `--api-key` 仍可覆盖 `--local` 默认值。

思考档位注入（不改 `@kern/agent`）：

```ts
const effort = args.reasoningEffort ?? parseReasoningEffortEnv(process.env.KERN_REASONING_EFFORT)
const session = new AgentSession({
  ...,
  streamFn: (streamModel, context, options) =>
    models.stream(
      streamModel,
      context,
      effort === undefined ? options : { ...options, reasoningEffort: effort }
    )
})
```

- 同时把 `effort` 传给 `runInteractiveMode(session, { reasoningEffort: effort, ... })`，用于 footer 展示。

### 3. `@kern/tui`：状态栏展示思考档位

- `StatusFooterProps` 增加可选 `reasoningEffort?: ReasoningEffort`（`@kern/tui` 不 import `@kern/cli`，类型在 tui 侧本地定义为字符串联合或复用 `@kern/ai` 类型；推荐 tui 定义 `ReasoningEffort` 或直接 `string` 避免新增依赖方向问题——实际 `@kern/tui` 可依赖 `@kern/ai` 类型，但保持视图模型自有用字面量联合 `'off' | 'low' | 'medium' | 'high' | 'xhigh'` 更独立）。
- `StatusFooter` 第二行：未设置时保持现有 `cwd (branch) · 扩展 N 个 ...` 不变；设置时在扩展段前插入 ` · 思考 ${props.reasoningEffort}`，例如：
  `~/project (main) · 思考 high · 扩展 0 个`
- `InteractiveControllerOptions` 增加 `reasoningEffort?: string`；`buildFooter()` 透传到 `footer.reasoningEffort`（未设置时不写字段）。
- `runInteractiveMode` options 增加 `reasoningEffort?: string` 并传给 `InteractiveController`。

### 4. 文档同步

- `README.md`：CLI 选项表增加 `--local`、`--reasoning-effort`、`KERN_REASONING_EFFORT`；快捷启动示例增加 `kern -tui --local`；说明 `off` 关闭模型思考、`--thinking`/`/thinking` 仍是展示开关。
- `docs/architecture.md`：CLI 参数列表与上下文/思考配置说明同步；TUI 状态栏说明补充可选思考档位。
- `AGENTS.md`：常用命令示例把本地启动简化为 `kern -tui --local`（保留原显式参数示例亦可）。
- `docs/changes/README.md`：归档本变更。

## 层边界符合性说明

- 依赖方向是否符合 `cli → agent → ai`？是。`@kern/ai` 仅扩展 `StreamOptions` 类型与 OpenAI-compatible 请求体；`@kern/agent` 零改动；`@kern/tui` 不 import `@kern/cli`。
- 扩展是否放在 `cli` 或独立包而非污染 `agent` / `ai`？是，本次是 CLI 启动参数与 Provider 透传，不改内核循环。
- 新增了哪些 `AgentLoopConfig` 字段？无。
- 新增运行时依赖？无。

## 涉及文件清单

- 修改：
  - `packages/ai/src/types.ts`
  - `packages/ai/src/providers/openai-compatible.ts`
  - `packages/ai/src/providers/openai-compatible.test.ts`
  - `packages/cli/src/cli.ts`
  - `packages/cli/src/cli.test.ts`
  - `packages/cli/src/model-config.ts`（新增 `resolveConnectionConfig` / `parseReasoningEffort` 等纯函数）
  - `packages/cli/src/model-config.test.ts`
  - `packages/cli/src/interactive/controller.ts`
  - `packages/cli/src/interactive/controller.test.ts`
  - `packages/cli/src/modes/interactive-mode.ts`
  - `packages/tui/src/types.ts`
  - `packages/tui/src/components/status-footer.tsx`
  - `packages/tui/src/components/status-footer.test.tsx`
  - `README.md`、`docs/architecture.md`、`AGENTS.md`、`docs/changes/README.md`
- 新增：`docs/changes/20261227-cli-startup-model-options/{proposal,design,tasks}.md`
- 删除：无。

## 与既有文档和协议的关系

- `StreamOptions` 仅新增可选字段，向后兼容；现有调用方不传时行为不变。
- `--thinking` / `/thinking` 语义不变，仅新增模型侧思考档位参数；文档需明确区分「思考展示」与「模型思考强度」。
- Session JSONL 兼容：不涉及。

## 风险与已知坑

- `reasoning_effort` 对非 LM Studio 云端端点的效果取决于服务端；默认不发送，仅用户显式指定时透传。
- Qwen4 不支持 `medium`，CLI 不做模型特判（可传但 LM Studio 会退回默认 `on/high`），README/help 中注明模型支持档位由模型决定。
- `--local` 必须屏蔽云端 `OPENAI_API_KEY`，避免把云端密钥发给本地服务；同时保留显式 `--api-key` / `KERN_API_KEY` 给需要鉴权的本地服务。
- 本地模型上下文探测仍生效：`--local` 使用 localhost 自动探测（当前 498779 → `/499k`）；`deepseek-flash` 继续走内置 1,048,576 预设（`/1049k`）。
- 适合本地模型的切片（`resolveConnectionConfig` / `parseReasoningEffort` 纯函数与单测）优先按 dogfood 流程派给本地 Qwen；CLI/TUI 接线由强模型负责。

import type {
  Logger,
  MetadataScope,
  ModelProvider,
  Principal,
  ToolCall,
  ToolOutputDelta,
  ToolResult,
  ToolSpec,
  Usage
} from './protocol.ts'
import type { Checkpointer, PendingApproval, PendingCall, RunLimits, RunState } from './state.ts'

/** 插件服务注册表；插件之间只通过服务名消费，不静态 import。 */
export interface ServiceRegistry {
  get<T>(name: string): T | undefined
}

/**
 * 主路径钩子 / 工具执行可见的完整运行上下文。
 * state 是只读视图；usage 通过 getUsage() 读 thread 累计。
 */
export interface RunContext {
  runId: string
  threadId: string
  limits: RunLimits
  signal: AbortSignal
  principal?: Principal
  readonly state: Readonly<RunState>
  getUsage(): Usage
  logger: Logger
  services: ServiceRegistry
  checkpointer: Checkpointer
  provider: ModelProvider
  metadata(pluginName: string): MetadataScope
}

/**
 * 观察钩子的受限上下文。
 * 故意不暴露 checkpointer / provider / services，避免 telemetry 等观察者绕过分层改状态。
 */
export interface ObserverContext {
  runId: string
  threadId: string
  signal: AbortSignal
  logger: Logger
  metadata(pluginName: string): MetadataScope
}

/** 工具权限判定；can 是 allow / deny，requiresApproval 决定是否 ask。 */
export interface PermissionSet {
  can(toolName: string, input: unknown): boolean
  requiresApproval(toolName: string, input: unknown): boolean
}

/** 工具执行期上下文；由 core 构造骨架，principal / permissions 由 ToolContextFactory 提供。 */
export interface ToolContext {
  signal: AbortSignal
  principal?: Principal
  permissions: PermissionSet
  logger: Logger
  services: ServiceRegistry
  emitOutput(chunk: ToolOutputDelta): void
}

/**
 * wrapToolCall 前置闸门的每调用上下文。
 * 审批插件同时拿到 state、pendingCall、approval decision 与 permissions。
 */
export interface ToolCallContext {
  readonly state: Readonly<RunState>
  readonly call: ToolCall
  readonly pendingCall: Readonly<PendingCall>
  readonly approval?: Readonly<PendingApproval>
  readonly toolContext: ToolContext
}

/** harness 注册的权限工厂；principal 来自 RunState，resume 时不得替换。 */
export interface ToolContextFactory {
  create(input: { principal?: Principal; run: RunContext }): {
    principal?: Principal
    permissions: PermissionSet
  }
}

/**
 * core 唯一接受的注册工具形态（design 05 §7）。
 * spec 持有 JSON Schema（协议层唯一真源）；validate 由作者侧 defineTool 编译。
 */
export interface RegisteredTool {
  spec: ToolSpec
  validate(input: unknown): { ok: true; value: unknown } | { ok: false; error: string }
  timeoutMs: number
  concurrencySafe: boolean
  requiresApproval?: boolean
  sideEffect?: 'idempotent' | 'non-idempotent'
  tags?: string[]
  execute(input: unknown, ctx: ToolContext): Promise<ToolResult>
}

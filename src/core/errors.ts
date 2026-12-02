import type { PendingApproval } from './state.ts'

// 这些错误是「会被 throw / catch」的控制流值，不是普通返回值，所以用 class：
// 1. catch 侧用 instanceof 精确分支，避免比较 message / code 字符串；
// 2. Error 自带 stack / cause，跨 async generator / Promise 边界保留调用链；
// 3. AbortError / ToolSuspended 必须与业务失败区分，不能混成 ToolResult。
// 如果只需要传递错误数据而不抛出，用 Result 对象更轻；只要还要 throw，就保留 class。

/** 内核错误基类；code 供消费者做稳定分支，message 只给人看。 */
export class KernelError extends Error {
  readonly code: string

  constructor(message: string, code = 'KERNEL_ERROR') {
    super(message)
    this.name = new.target.name
    this.code = code
  }
}

/** 中止是控制流，不是错误；loop 只发 run-aborted，不发 error 事件。 */
export class AbortError extends Error {
  constructor(message = 'run aborted') {
    super(message)
    this.name = 'AbortError'
  }
}

/** run 级 maxIterations 超限；比较 runStep。 */
export class MaxIterationsError extends KernelError {
  constructor(limit: number) {
    super(`max iterations exceeded: ${limit}`, 'MAX_ITERATIONS')
  }
}

/** thread 级 maxTotalSteps 超限；防「重启重置计数」绕过。 */
export class MaxTotalStepsError extends KernelError {
  constructor(limit: number) {
    super(`max total steps exceeded: ${limit}`, 'MAX_TOTAL_STEPS')
  }
}

/** 同一 thread 已有进行中的 run；进入条件失败，优先于不可恢复错误。 */
export class ThreadBusyError extends KernelError {
  constructor(threadId: string) {
    super(`thread is busy: ${threadId}`, 'THREAD_BUSY')
  }
}

/** thread 处于 awaiting-approval / running，必须走 resume()。 */
export class ThreadNotResumableError extends KernelError {
  constructor(threadId: string) {
    super(`thread is not resumable: ${threadId}`, 'THREAD_NOT_RESUMABLE')
  }
}

/** 预算插件在前置检查中抛出；类定义在 core，保证消费者统一识别。 */
export class BudgetExceededError extends KernelError {
  constructor(message = 'token budget exceeded') {
    super(message, 'BUDGET_EXCEEDED')
  }
}

/** 调用方传入的 principal 与 RunState 持久化值不一致；不静默覆盖。 */
export class PrincipalMismatchError extends KernelError {
  constructor(threadId: string) {
    super(`principal mismatch for thread: ${threadId}`, 'PRINCIPAL_MISMATCH')
  }
}

/** checkpoint 保存失败；保存点 ⑤ 只做一次 best-effort，不递归 finalize。 */
export class CheckpointError extends KernelError {
  constructor(message: string, cause?: unknown) {
    super(message, 'CHECKPOINT_ERROR')
    if (cause !== undefined) this.cause = cause
  }
}

/**
 * 模型 API 错误。
 * kind='retryable' 交给 model-retry；'fatal' 直接中止；
 * 'context-overflow' 交给 compaction，原样重试必再失败。
 */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind: 'retryable' | 'fatal' | 'context-overflow',
    readonly status?: number
  ) {
    super(message)
    this.name = 'ProviderError'
  }
}

/** 工具管线自身故障（transform / 序列化等），与业务失败不同，会中止 run。 */
export class ToolPipelineError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ToolPipelineError'
  }
}

/** 审批暂停信号，不是错误；必须原样穿透 wrapToolCall / executeTools，由 loop 收口。 */
export class ToolSuspended extends Error {
  constructor(readonly approval: PendingApproval) {
    super('tool suspended for approval')
    this.name = 'ToolSuspended'
  }
}

/** 兼容 DOMException 的 AbortError 与自定义 AbortError。 */
export function isAbortError(error: unknown): error is AbortError {
  return (
    error instanceof AbortError ||
    (error instanceof Error && error.name === 'AbortError')
  )
}

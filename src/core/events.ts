import type { KernelError, ProviderError, ToolPipelineError } from './errors.ts'
import type { FinishReason, ToolCall, ToolResult, Usage } from './protocol.ts'
import type { RunPhase, RunState } from './state.ts'

/**
 * 所有事件共有的信封。
 * seq 在 run 内单调递增；transformEvent 丢弃事件会造成空洞，但排序仍以 seq 为准。
 */
export interface EventEnvelope {
  runId: string
  seq: number
  timestamp: number
  spanId?: string // [v0.2] telemetry 建树用
  parentSpanId?: string // [v0.2]
}

/**
 * Agent run 的出站事件 union。
 * 事件配对不变量：每个 tool-call-started 必须有且只有一个终结事件
 * （tool-call-completed / tool-call-retrying / tool-call-cancelled）。
 */
export type AgentEvent = EventEnvelope &
  // 新 run 开始；resume 不发这个，改发 run-resumed
  (
    | { type: 'run-started'; threadId: string }
    // resume 进入；phase 是断点重入点
    | { type: 'run-resumed'; threadId: string; phase: RunPhase }
    | { type: 'turn-started'; runStep: number }
    // 模型文本增量；内核原样透传，节流在消费者侧
    | { type: 'text-delta'; delta: string }
    | { type: 'reasoning-delta'; delta: string }
    // 工具真正开始执行时播报；审批挂起不发
    | {
        type: 'tool-call-started'
        toolCallId: string
        name: string
      }
    // 工具实时 stdout / stderr；由 ctx.emitOutput 产生
    | {
        type: 'tool-output-delta'
        toolCallId: string
        stream: 'stdout' | 'stderr'
        delta: string
      }
    // 工具终结事件；ok=false 也可能是业务失败
    | {
        type: 'tool-call-completed'
        call: ToolCall
        result: ToolResult
      }
    // 幂等重试收口旧 attempt；不新建执行 span
    | {
        type: 'tool-call-retrying'
        toolCallId: string
        fromAttemptId?: string
        reason: 'idempotent-recovery'
      }
    // 审批拒绝 / 超时 / abort 的终结事件
    | {
        type: 'tool-call-cancelled'
        toolCallId: string
        reason: 'denied' | 'expired' | 'aborted'
      }
    // HITL 暂停；正常暂停事件，不是 error
    | {
        type: 'approval-requested'
        approvalId: string
        call: ToolCall
        options: Array<'allow' | 'deny'>
        expiresAt?: number
      }
    | { type: 'turn-finished'; runStep: number }
    // run 正常结束；usageDelta / runUsage / threadUsage 三种口径（M-05 必填）
    | {
        type: 'run-finished'
        output: string
        finishReason: FinishReason
        usageDelta: Usage
        runUsage: Usage
        threadUsage: Usage
      }
    // abort 是控制流，不带 error 字段
    | { type: 'run-aborted'; reason?: string }
    // 内核 / Provider / 工具管线错误；先发事件再 throw
    | {
        type: 'error'
        error: KernelError | ProviderError | ToolPipelineError
      }
  )

/** 去掉信封的事件体 union（分布式 Omit）；envelope helper 据此保留字面量 type。 */
export type AgentEventBody = AgentEvent extends infer E
  ? E extends AgentEvent
    ? Omit<E, keyof EventEnvelope>
    : never
  : never

/**
 * F-01：先递增 state.seq 预留序号再构造信封。
 * 挂起/终态事件先 envelope → checkpoint → yield，跨 suspend/resume 不重复。
 */
export function envelope(state: Pick<RunState, 'runId' | 'seq'>, body: AgentEventBody): AgentEvent {
  state.seq += 1
  const env: EventEnvelope = {
    runId: state.runId,
    seq: state.seq,
    timestamp: Date.now()
  }
  return { ...env, ...body } as AgentEvent
}

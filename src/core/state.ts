import type {
  Message,
  Principal,
  ToolCall,
  ToolResult,
  Usage
} from './protocol.ts'

/**
 * run 的生命周期状态。
 * 加载到 'running' 表示上一次进程留下的崩溃残留；
 * 'awaiting-approval' 是唯一可正常暂停的非终态。
 */
export type RunStatus =
  | 'running'
  | 'awaiting-approval'
  | 'done'
  | 'error'
  | 'aborted'

/**
 * resume 的重入点。
 * 每个保存点必须显式写入 phase，不能靠猜；
 * ③ / ④ 必须是 'tools'，否则恢复时会误重发 callModel。
 */
export type RunPhase = 'model' | 'tools' | 'turn-end'

/**
 * 单个工具调用的持久化单元。
 * status 只有三态；业务失败 = completed + result.ok=false。
 * attemptId 用于识别「执行中崩溃」，按 sideEffect 决定重试或失败。
 */
export interface PendingCall {
  call: ToolCall
  status: 'pending' | 'running' | 'completed'
  attemptId?: string
  result?: ToolResult
}

/**
 * 审批挂起项。
 * decision 先落盘再执行；expiresAt 优先于任何 late decision。
 */
export interface PendingApproval {
  approvalId: string
  toolCallId: string
  call: ToolCall
  requestedAt: number
  options: Array<'allow' | 'deny'>
  decision?: 'allow' | 'deny'
  decidedAt?: number
  expiresAt?: number
}

/**
 * 一次 thread 的全部可恢复信息。
 * 纯数据、必须可 JSON 序列化；transformInput 只返回请求视图，不写回 messages。
 */
export interface RunState {
  version: 1 // schema 版本，迁移函数表预留
  threadId: string // 会话隔离键 / checkpointer 主键
  runId: string // 当前 run；resume 保持同一 id，新 run 重新生成
  status: RunStatus
  phase: RunPhase
  seq: number // 当前 run 的事件序号；resume 继续递增，不重置
  messages: Message[] // canonical 全量历史，含 tool_use / tool_result
  runStep: number // run 级 turn 计数；maxIterations 比较它
  totalSteps: number // thread 级 turn 计数；maxTotalSteps 比较它
  usage: Usage // thread 累计 token 用量
  runUsage: Usage // 本次 run 累计；新 run 重置
  pendingToolCalls: PendingCall[] // 工具派发 / 执行 / 完成的持久化单元
  pendingApprovals: PendingApproval[] // 审批挂起项；终态清空
  principal?: Principal // opaque 身份；首次 stream 写入，resume 只读
  metadata: Record<string, unknown> // 插件命名空间键 metadata['plugin:<name>']
}

/** run 级与 thread 级硬上限；maxIterations 是 run 级，maxTotalSteps 是 thread 级。 */
export interface RunLimits {
  maxIterations: number
  maxTotalSteps: number
  maxWallTimeMs?: number
  maxTokens?: number
}

/**
 * 状态持久化接口。
 * save 失败视为 fatal；实现可以是内存 / SQLite / PG。
 */
export interface Checkpointer {
  save(state: RunState): Promise<void>
  load(threadId: string): Promise<RunState | null>
  delete?(threadId: string): Promise<void>
}

const INITIAL_USAGE: Usage = {
  inputTokens: 0,
  outputTokens: 0
}

/** 创建一个新 run 的初始状态；runId 默认随机生成。 */
export function createRunState(
  threadId: string,
  runId: string = crypto.randomUUID()
): RunState {
  return {
    version: 1,
    threadId,
    runId,
    status: 'running',
    phase: 'model',
    seq: 0,
    messages: [],
    runStep: 0,
    totalSteps: 0,
    usage: { ...INITIAL_USAGE },
    runUsage: { ...INITIAL_USAGE },
    pendingToolCalls: [],
    pendingApprovals: [],
    metadata: {}
  }
}

/** 累加两段 usage；可选字段只在任意一侧存在时才产生。 */
export function addUsage(left: Usage, right: Usage): Usage {
  const cached = optionalSum(left.cachedInputTokens, right.cachedInputTokens)
  const reasoning = optionalSum(left.reasoningTokens, right.reasoningTokens)

  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    ...(cached === undefined ? {} : { cachedInputTokens: cached }),
    ...(reasoning === undefined ? {} : { reasoningTokens: reasoning })
  }
}

/** 构造成功结果；内容统一走 ContentBlock，Provider 边界再字符串化。 */
export function okResult(text: string): ToolResult {
  return {
    ok: true,
    content: [{ type: 'text', text }]
  }
}

/** 构造业务失败结果；ok=false 回传模型自纠，不中止 run。 */
export function failResult(code: string, message: string): ToolResult {
  return {
    ok: false,
    content: [{ type: 'text', text: message }],
    error: { code, message }
  }
}

/** 判断是否终态；终态不允许 resume，只能开新 run。 */
export function isTerminalStatus(status: RunStatus): boolean {
  return status === 'done' || status === 'error' || status === 'aborted'
}

/**
 * 校验 checkpoint / 恢复必须满足的消息不变量：
 * 1. tool_use 不重复；
 * 2. tool_result 不重复，且必须有配对 tool_use；
 * 3. pendingToolCalls 为空时，每个 tool_use 都有 tool_result；
 * 4. 终态时 pendingToolCalls / pendingApprovals 为空。
 */
export function assertMessagePairing(state: RunState): void {
  const toolUseIds = new Set<string>()

  for (const message of state.messages) {
    if (message.role !== 'assistant') continue

    for (const block of message.content) {
      if (block.type !== 'tool-use') continue

      if (toolUseIds.has(block.call.id)) {
        throw new Error(`duplicate tool_use: ${block.call.id}`)
      }
      toolUseIds.add(block.call.id)
    }
  }

  const toolResultIds = new Set<string>()

  for (const message of state.messages) {
    if (message.role !== 'tool') continue

    if (toolResultIds.has(message.toolCallId)) {
      throw new Error(`duplicate tool_result: ${message.toolCallId}`)
    }
    if (!toolUseIds.has(message.toolCallId)) {
      throw new Error(`orphan tool_result: ${message.toolCallId}`)
    }
    toolResultIds.add(message.toolCallId)
  }

  if (state.pendingToolCalls.length === 0) {
    for (const id of toolUseIds) {
      if (!toolResultIds.has(id)) {
        throw new Error(`missing tool_result: ${id}`)
      }
    }
  }

  if (!isTerminalStatus(state.status)) return

  if (state.pendingToolCalls.length > 0) {
    throw new Error('pendingToolCalls must be empty at terminal state')
  }
  if (state.pendingApprovals.length > 0) {
    throw new Error('pendingApprovals must be empty at terminal state')
  }
}

function optionalSum(
  left: number | undefined,
  right: number | undefined
): number | undefined {
  if (left === undefined && right === undefined) return undefined
  return (left ?? 0) + (right ?? 0)
}

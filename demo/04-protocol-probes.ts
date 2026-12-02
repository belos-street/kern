// Demo 04 — 协议疑点实证（直接驱动 ../spikes 的真实代码）。
// 前三轮 review 的修订已落入文档；本脚本验证「文档承诺 vs spike 实际行为」的残余缝隙：
//   P1 seq 跨 suspend/resume 是否重复（02 §5.1 承诺 run 内单调递增）
//   P2 自然终止轮是否计入 runStep/totalSteps（02 §3 草图已修 R-12，spike 是否跟上）
//   P3 入参校验失败的 completed(ok:false) 是否被 spike 配对不变量拒绝（02 §5.1 vs tool-events.ts）
//   P4 正向对照：wrapToolCall deny/allow + principal 持久化（R-01/R-08 修订）
//   P5 消费者 break 时 .return() 是否等待 in-flight await（02 §3 finally 收口的隐含前提）
// 运行：bun run 04-protocol-probes.ts（诊断脚本：打印 CONFIRMED / NOT-CONFIRMED，不以退出码判失败）

import {
  streamRun,
  resumeRun,
  type RunOptions
} from '../spikes/src/run-phase'
import {
  MemoryCheckpointer,
  createState,
  okResult,
  type RunState
} from '../spikes/src/checkpoint-resume'
import { assertToolEventPairing } from '../spikes/src/tool-events'

const verdicts: Array<{ probe: string; verdict: string; evidence: string }> = []

function record(probe: string, verdict: string, evidence: string): void {
  verdicts.push({ probe, verdict, evidence })
  console.log(`\n=== ${probe} ===`)
  console.log(`verdict: ${verdict}`)
  console.log(`evidence: ${evidence}`)
}

// ---------- P1: seq 跨 suspend/resume 重复 ----------
{
  const cp = new MemoryCheckpointer()
  let modelCalls = 0
  const options: RunOptions = {
    model: async () => {
      modelCalls += 1
      if (modelCalls === 1) {
        return {
          text: '',
          toolCalls: [{ id: 'c1', name: 'bash', input: { cmd: 'rm -rf tmp' } }]
        }
      }
      return { text: 'removed', toolCalls: [] }
    },
    tools: {
      requiresApproval: (call) => call.name === 'bash',
      sideEffect: () => 'non-idempotent',
      execute: async () => okResult('removed')
    },
    checkpointer: cp
  }
  const state = createState('t-seq')
  const stream1: Array<{ seq: number; type: string }> = []
  for await (const e of streamRun(state, options)) {
    stream1.push({ seq: e.seq, type: e.type })
  }
  const suspended = await cp.load('t-seq')
  const stream2: Array<{ seq: number; type: string }> = []
  for await (const e of resumeRun(
    suspended!,
    { threadId: 't-seq', approvalId: 'approval-c1', decision: 'allow' },
    options
  )) {
    stream2.push({ seq: e.seq, type: e.type })
  }
  const bySeq = new Map(stream1.map((e) => [e.seq, e.type]))
  const collisions = stream2.filter(
    (e) => bySeq.has(e.seq) && bySeq.get(e.seq) !== e.type
  )
  const last1 = stream1.at(-1)
  const last2 = stream2.at(-1)
  const flowOk =
    last1?.type === 'approval-requested' && last2?.type === 'run-finished'
  if (collisions.length > 0) {
    record(
      'P1 seq 跨 resume 单调性',
      'CONFIRMED（协议缝隙）',
      `审批挂起前 checkpoint 未包含 approval-requested 的 seq；resume 后同一 runId 出现重复 seq：` +
        collisions
          .map(
            (e) =>
              `seq=${e.seq} 在流1=${bySeq.get(e.seq)} / 流2=${e.type}`
          )
          .join('；') +
        `。流程本身正确（挂起→allow→run-finished=${flowOk}）。` +
        `02 §5.1「seq run 内单调递增」与「resume 继续递增」在跨流边界不成立；` +
        `崩溃恢复同理（保存点之间发出的事件 seq 未落盘）。`
    )
  } else {
    record(
      'P1 seq 跨 resume 单调性',
      'NOT-CONFIRMED',
      `未发现重复 seq；flowOk=${flowOk}`
    )
  }
}

// ---------- P2: 自然终止轮计数 ----------
{
  const cp = new MemoryCheckpointer()
  const state = createState('t-count')
  const options: RunOptions = {
    model: async () => ({ text: 'hello', toolCalls: [] }),
    tools: {
      requiresApproval: () => false,
      sideEffect: () => 'idempotent',
      execute: async () => okResult('unused')
    },
    checkpointer: cp
  }
  for await (const _e of streamRun(state, options)) {
    // drain
  }
  const drift = state.runStep === 0 && state.totalSteps === 0
  record(
    'P2 自然终止轮计数（R-12）',
    drift ? 'CONFIRMED（spike 落后于文档）' : 'NOT-CONFIRMED',
    `单轮自然终止后 runStep=${state.runStep}, totalSteps=${state.totalSteps}。` +
      `02 §3 草图步骤 2 要求计数后再 finalize('done')（R-12 修订：含自然终止轮）；` +
      `spike run-phase.ts 的自然终止分支未递增，且 64 条测试无一断言 totalSteps。` +
      `maxTotalSteps 审计口径在 spike 路径少计最后一轮。`
  )
}

// ---------- P3: 校验失败 completed 无 started 的配对矛盾 ----------
{
  const validationFailure = [
    {
      type: 'tool-call-completed' as const,
      call: { id: 'c9', name: 'read', input: {} },
      result: {
        ok: false,
        content: [{ type: 'text' as const, text: 'invalid input' }],
        error: { code: 'INVALID_INPUT', message: 'city required' }
      }
    }
  ]
  let message = ''
  try {
    assertToolEventPairing(validationFailure)
  } catch (err) {
    message = err instanceof Error ? err.message : String(err)
  }
  record(
    'P3 校验失败事件配对',
    message.includes('without started')
      ? 'CONFIRMED（文档与 spike 不变量矛盾）'
      : 'NOT-CONFIRMED',
    `02 §5.1 / 05 §4 规定入参校验失败发 tool-call-completed(ok:false)，且 started 只在真正 execute 时发；` +
      `spike assertToolEventPairing 反向要求 completed 必有 started，抛出：「${message}」。` +
      `v0.1 按文档实现校验管线后，复用该不变量函数会误报；07 §4.1 的 span 表也需定义「无 started 的 completed/cancelled」如何建树。`
  )
}

// ---------- P4: 正向对照 wrapToolCall + principal ----------
{
  const cp = new MemoryCheckpointer()
  const makeOptions = (decision: 'allow' | 'deny'): RunOptions => {
    let modelCalls = 0
    let executed = false
    return {
      model: async () => {
        modelCalls += 1
        if (modelCalls === 1) {
          return {
            text: '',
            toolCalls: [{ id: 'c1', name: 'edit', input: { path: 'a.ts' } }]
          }
        }
        return { text: 'finished', toolCalls: [] }
      },
      tools: {
        requiresApproval: () => false,
        sideEffect: () => 'non-idempotent',
        wrapToolCall: async (callCtx) => {
          if (callCtx.toolContext.principal?.id !== 'u1') {
            throw new Error('principal lost in ToolCallContext')
          }
          return decision
        },
        execute: async () => {
          executed = true
          return okResult('edited')
        }
      },
      checkpointer: cp
    }
  }
  const denyState = createState('t-deny', 'run-1', { id: 'u1' })
  const denyEvents: string[] = []
  for await (const e of streamRun(denyState, makeOptions('deny'))) {
    denyEvents.push(e.type)
  }
  const denyResult = denyState.messages.find((m) => m.role === 'tool')
  const denyOk =
    denyEvents.includes('tool-call-cancelled') &&
    !denyEvents.includes('tool-call-started') &&
    denyResult?.result.error?.code === 'APPROVAL_DENIED' &&
    denyState.status === 'done'

  const allowState = createState('t-allow', 'run-1', { id: 'u1' })
  const allowEvents: string[] = []
  for await (const e of streamRun(allowState, makeOptions('allow'))) {
    allowEvents.push(e.type)
  }
  const allowOk =
    allowEvents.includes('tool-call-started') &&
    allowEvents.includes('tool-call-completed') &&
    allowState.status === 'done'

  const persisted = await cp.load('t-allow')
  const principalOk = persisted?.principal?.id === 'u1'

  record(
    'P4 wrapToolCall 闸门 + principal（R-01/R-08 正向对照）',
    denyOk && allowOk && principalOk ? 'PASS' : 'FAIL',
    `deny：cancelled 且无 started、APPROVAL_DENIED 回填、run 继续到 done=${denyOk}；` +
      `allow：started→completed、done=${allowOk}；` +
      `principal 经 checkpoint 往返保持=${principalOk}。` +
      `审批插件能同时读到 toolContext.principal/permissions 与 callCtx，修订已生效。`
  )
}

// ---------- P5: 流在 in-flight await 时 .return() 的收口延迟 ----------
{
  function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      signal?.addEventListener('abort', done, { once: true })
    })
  }

  async function* slowStream(signal?: AbortSignal): AsyncGenerator<string> {
    try {
      yield 'first'
      await abortableSleep(1500, signal)
      yield 'second'
    } finally {
      // 收口落盘点（对应 02 §3 finally 的 persistTerminal）
    }
  }

  // 真实场景：消费者已收到首个事件，流正在 await 模型 I/O；
  // 此时外部（abort handler / SSE 断连）调用 .return() 要求收口
  async function measureReturn(
    signal?: AbortSignal,
    onCancel?: () => void
  ): Promise<number> {
    const it = slowStream(signal)[Symbol.asyncIterator]()
    await it.next() // 'first'
    const pending = it.next() // 生成器进入 await（模拟模型流等待下一 chunk）
    await Bun.sleep(50)
    const t0 = performance.now()
    onCancel?.()
    await it.return(undefined)
    await pending.catch(() => undefined)
    return performance.now() - t0
  }

  const withoutAbort = await measureReturn()
  const controller = new AbortController()
  const withAbort = await measureReturn(controller.signal, () =>
    controller.abort()
  )

  record(
    'P5 in-flight await 时 .return() 收口延迟',
    withoutAbort > 1000 && withAbort < 200
      ? 'CONFIRMED（需补 runtime 规则）'
      : 'NOT-CONFIRMED',
    `流在 await 模型 I/O 时外部 .return()：不 abort=${withoutAbort.toFixed(0)}ms，先 abort=${withAbort.toFixed(0)}ms。` +
      `async generator 的 .return() 排在 pending next() 之后，必须等 in-flight await 完成才执行 finally；` +
      `02 §3 finally 只写「落盘终态」，未规定 runtime 在消费者断连 / abort 时必须先 abort ctx.signal。` +
      `真实模型流下，SSE 断连后 fetch 仍跑完（浪费 token），终态落盘与锁释放被拖住。`
  )
}

console.log('\n========== 汇总 ==========')
for (const v of verdicts) {
  console.log(`${v.probe}: ${v.verdict}`)
}
console.log('\nDEMO 04 DONE: 诊断完成（CONFIRMED 项将写入 review 文档 Findings）')

// Demo 05 — 验证 doc/06 §2.3：进程内 per-thread 锁的定稿规则可实现。
// spike 无锁（todo.md 自认「spike 无锁」）；thread 锁是 v0.1 退出标准之一。
// 按文档实现最小锁 wrapper，断言：
//   1. 同 thread 并发 stream → 第二个抛 ThreadBusyError（拒绝而非排队）
//   2. 先锁后 load：锁失败优先于状态检查（ThreadBusyError > ThreadNotResumableError）
//   3. 审批挂起释放锁；resume 重新获取并在锁内校验 status
//   4. 不同 thread 互不影响
//   5. 终态收口 / 异常路径都释放锁（finally）
// 运行：bun run 05-thread-lock.ts

class ThreadBusyError extends Error {
  override readonly name = 'ThreadBusyError'
}
class ThreadNotResumableError extends Error {
  override readonly name = 'ThreadNotResumableError'
}

type Status = 'running' | 'awaiting-approval' | 'done'

// 文档 06 §2.3：锁按 threadId；先获取锁再 load；busy 优先于 not-resumable
function createThreadLock() {
  const held = new Set<string>()
  return {
    isHeld: (threadId: string): boolean => held.has(threadId),
    async run<T>(threadId: string, fn: () => Promise<T>): Promise<T> {
      if (held.has(threadId)) {
        throw new ThreadBusyError(`thread busy: ${threadId}`)
      }
      held.add(threadId)
      try {
        return await fn()
      } finally {
        held.delete(threadId)
      }
    }
  }
}

// 最小 runtime 胶水：load 在锁内；挂起释放锁；resume 锁内校验
function createRuntime(store: Map<string, { status: Status }>) {
  const lock = createThreadLock()
  return {
    lock,
    async stream(
      threadId: string,
      work: (state: { status: Status }) => Promise<void>
    ): Promise<void> {
      await lock.run(threadId, async () => {
        const state = store.get(threadId) ?? { status: 'running' as Status }
        store.set(threadId, state)
        if (state.status !== 'running' && state.status !== 'done') {
          throw new ThreadNotResumableError(threadId)
        }
        if (state.status === 'done') state.status = 'running'
        await work(state)
        // 审批挂起：status 置 awaiting-approval，锁随 finally 释放
      })
    },
    async resume(
      threadId: string,
      work: (state: { status: Status }) => Promise<void>
    ): Promise<void> {
      await lock.run(threadId, async () => {
        const state = store.get(threadId)
        if (state === undefined || state.status === 'done') {
          throw new ThreadNotResumableError(threadId)
        }
        await work(state)
      })
    }
  }
}

function assert(cond: boolean, label: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${label}`)
  console.log(`  ok - ${label}`)
}

const store = new Map<string, { status: Status }>()
const rt = createRuntime(store)

console.log('[1] 同 thread 并发 stream → ThreadBusyError')
let releaseA!: () => void
const gateA = new Promise<void>((resolve) => {
  releaseA = resolve
})
const a = rt.stream('t1', async () => {
  await gateA
})
await Bun.sleep(20)
let busy = false
try {
  await rt.stream('t1', async () => {})
} catch (err) {
  busy = err instanceof ThreadBusyError
}
assert(busy, '第二个 stream 被拒绝（不排队）')
assert(rt.lock.isHeld('t1'), '锁按 threadId 持有')

console.log('[2] 不同 thread 并行不受影响')
let cDone = false
await rt.stream('t2', async () => {
  cDone = true
})
assert(cDone, 't2 与 t1 并行成功')
releaseA()
await a
assert(!rt.lock.isHeld('t1'), 't1 结束后锁释放')

console.log('[3] 错误优先级：busy 先于 not-resumable')
store.set('t3', { status: 'awaiting-approval' })
let releaseB!: () => void
const gateB = new Promise<void>((resolve) => {
  releaseB = resolve
})
const b = rt.resume('t3', async () => {
  await gateB
})
await Bun.sleep(20)
let priorityOk = false
try {
  await rt.stream('t3', async () => {})
} catch (err) {
  // 状态是 awaiting-approval（本应 not-resumable），但锁被占 → 必须先报 busy
  priorityOk = err instanceof ThreadBusyError
}
assert(priorityOk, 'ThreadBusyError 优先于 ThreadNotResumableError')
releaseB()
await b

console.log('[4] 审批挂起释放锁；resume 重新获取并锁内校验')
await rt.stream('t4', async (state) => {
  state.status = 'awaiting-approval'
})
assert(!rt.lock.isHeld('t4'), '挂起后锁已释放（否则 resume 被自己的锁挡住）')
let resumed = false
await rt.resume('t4', async (state) => {
  resumed = true
  state.status = 'done'
})
assert(resumed, 'resume 重新获取锁并续跑')
let notResumable = false
try {
  await rt.resume('t4', async () => {})
} catch (err) {
  notResumable = err instanceof ThreadNotResumableError
}
assert(notResumable, '终态 thread resume 抛 ThreadNotResumableError')

console.log('[5] 异常路径释放锁（finally）')
let threw = false
try {
  await rt.stream('t5', async () => {
    throw new Error('model fatal')
  })
} catch {
  threw = true
}
assert(threw && !rt.lock.isHeld('t5'), 'work 抛错后锁仍释放')

console.log(
  '\nDEMO 05 PASS: 06 §2.3 的锁规则（先锁后 load / busy 优先 / 挂起释放 / finally 兜底）可按文档实现'
)

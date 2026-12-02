import type { Checkpointer, RunState } from './state.ts'

/**
 * 内存 Checkpointer。
 * 用 JSON 做快照隔离：save 时序列化，load 时反序列化，
 * 避免调用方后续修改原 state 影响已保存版本。
 * v0.1 仅用于开发和测试；v0.2 换 SQLite。
 */
export class MemoryCheckpointer implements Checkpointer {
  private readonly states = new Map<string, string>()

  /** 保存整个 thread 的最新快照；失败语义由 loop 按 CheckpointError 处理。 */
  async save(state: RunState): Promise<void> {
    this.states.set(state.threadId, JSON.stringify(state))
  }

  /** 读取快照；不存在返回 null，由 runtime 决定新建 thread 还是报错。 */
  async load(threadId: string): Promise<RunState | null> {
    const raw = this.states.get(threadId)
    if (raw === undefined) return null

    return JSON.parse(raw) as RunState
  }

  /** 删除 thread；只用于测试 / 清理，不影响进行中的 run。 */
  async delete(threadId: string): Promise<void> {
    this.states.delete(threadId)
  }
}

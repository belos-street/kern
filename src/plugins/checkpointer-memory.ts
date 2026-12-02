import type { KernelPlugin } from '@/core/hooks.ts'
import type { Checkpointer, RunState } from '@/core/state.ts'

/**
 * 内存 Checkpointer 插件（v0.1 开发 / 测试用，v0.2 换 SQLite）。
 * 用 JSON 做快照隔离：save 序列化、load 反序列化，避免调用方修改影响已保存版本。
 */
export class MemoryCheckpointer implements Checkpointer {
  private readonly states = new Map<string, string>()

  async save(state: RunState): Promise<void> {
    this.states.set(state.threadId, JSON.stringify(state))
  }

  async load(threadId: string): Promise<RunState | null> {
    const raw = this.states.get(threadId)
    if (raw === undefined) return null
    return JSON.parse(raw) as RunState
  }

  async delete(threadId: string): Promise<void> {
    this.states.delete(threadId)
  }
}

/** 注册保留服务名 checkpointer；runtime setup 后强制解析。 */
export function memoryCheckpointerPlugin(
  checkpointer: MemoryCheckpointer = new MemoryCheckpointer()
): KernelPlugin {
  return {
    name: 'checkpointer-memory',
    setup(ctx) {
      ctx.registerService('checkpointer', checkpointer)
    }
  }
}

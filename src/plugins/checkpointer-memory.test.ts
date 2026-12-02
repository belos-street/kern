import { describe, expect, test } from 'bun:test'
import { MemoryCheckpointer } from './checkpointer-memory.ts'
import { createRunState } from '@/core/state.ts'

describe('MemoryCheckpointer', () => {
  test('round-trips a run state without sharing references', async () => {
    const checkpointer = new MemoryCheckpointer()
    const state = createRunState('thread-1', 'run-1')
    state.messages = [
      {
        role: 'user',
        content: [{ type: 'text', text: 'hello' }]
      }
    ]
    state.principal = { id: 'user-1' }

    await checkpointer.save(state)

    const loaded = await checkpointer.load('thread-1')
    expect(loaded).toEqual(state)

    state.messages.push({
      role: 'user',
      content: [{ type: 'text', text: 'hello' }]
    })

    const reloaded = await checkpointer.load('thread-1')
    expect(reloaded?.messages).toHaveLength(1)
  })

  test('returns null for an unknown thread', async () => {
    const checkpointer = new MemoryCheckpointer()

    expect(await checkpointer.load('missing')).toBeNull()
  })

  test('deletes a thread', async () => {
    const checkpointer = new MemoryCheckpointer()
    await checkpointer.save(createRunState('thread-1', 'run-1'))
    await checkpointer.delete('thread-1')

    expect(await checkpointer.load('thread-1')).toBeNull()
  })
})

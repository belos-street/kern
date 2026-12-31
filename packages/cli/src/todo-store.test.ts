import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionManager } from './session-manager.ts'
import { createSessionTodoStore, readTodosFromSession } from './todo-store.ts'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('session todo store', () => {
  test('persists todo custom entries and reads latest list', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kern-todo-store-'))
    dirs.push(dir)
    const manager = SessionManager.inMemory(dir)
    const store = createSessionTodoStore(() => manager)
    expect(store.read()).toEqual([])
    expect(readTodosFromSession(manager)).toEqual([])

    const first = [{ content: 'one', status: 'pending' as const }]
    store.write(first)
    expect(readTodosFromSession(manager)).toEqual(first)
    expect(manager.getCustomEntries('todo').map((entry) => entry.data)).toEqual([first])

    const second = [
      { content: 'one', status: 'completed' as const },
      { id: 'b', content: 'two', status: 'in_progress' as const }
    ]
    store.write(second)
    expect(store.read()).toEqual(second)
    expect(readTodosFromSession(manager)).toEqual(second)
  })

  test('ignores malformed custom data', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kern-todo-store-'))
    dirs.push(dir)
    const manager = SessionManager.inMemory(dir)
    manager.appendCustom('todo', [{ content: '', status: 'pending' }, { content: 'ok' }])
    expect(readTodosFromSession(manager)).toEqual([])
  })
})

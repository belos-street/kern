import type { TodoItem, TodoStatus, TodoStore } from '@kern/tools'
import type { SessionManager } from './session-manager.ts'

const STATUSES: readonly TodoStatus[] = ['pending', 'in_progress', 'completed']

function parseTodoItem(value: unknown): TodoItem | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (typeof record.content !== 'string' || record.content.trim() === '') return undefined
  if (
    typeof record.status !== 'string' ||
    !(STATUSES as readonly string[]).includes(record.status)
  ) {
    return undefined
  }
  return {
    ...(typeof record.id === 'string' && record.id !== '' ? { id: record.id } : {}),
    content: record.content,
    status: record.status as TodoStatus
  }
}

export function readTodosFromSession(manager: SessionManager): TodoItem[] {
  const entries = manager.getCustomEntries('todo')
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (!entry || !Array.isArray(entry.data)) continue
    return entry.data.map(parseTodoItem).filter((item): item is TodoItem => item !== undefined)
  }
  return []
}

export function createSessionTodoStore(getManager: () => SessionManager): TodoStore {
  return {
    read(): TodoItem[] {
      try {
        return readTodosFromSession(getManager())
      } catch (error) {
        process.stderr.write(
          `Warning: 读取 todo 失败: ${error instanceof Error ? error.message : String(error)}\n`
        )
        return []
      }
    },
    write(todos: TodoItem[]): void {
      getManager().appendCustom('todo', todos)
    }
  }
}

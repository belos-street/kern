import type { AgentTool } from '@kern/agent'

export type TodoStatus = 'pending' | 'in_progress' | 'completed'

export interface TodoItem {
  id?: string
  content: string
  status: TodoStatus
}

export interface TodoStore {
  read(): TodoItem[]
  write(todos: TodoItem[]): void
}

export interface TodoWriteParams {
  todos: Array<{
    id?: string
    content: string
    status: TodoStatus
  }>
}

const STATUS_MARKS: Record<TodoStatus, string> = {
  pending: '[ ]',
  in_progress: '[~]',
  completed: '[x]'
}

export function formatTodoList(todos: TodoItem[]): string {
  return todos.map((todo) => `${STATUS_MARKS[todo.status]} ${todo.content}`).join('\n')
}

export function formatTodoPrompt(todos: TodoItem[]): string {
  const incomplete = todos.filter((todo) => todo.status !== 'completed')
  if (incomplete.length === 0) return ''
  return `Current todo list:\n${formatTodoList(incomplete)}`
}

export function createTodoWriteTool(store: TodoStore): AgentTool<TodoWriteParams> {
  return {
    name: 'todo_write',
    label: 'Todo Write',
    description:
      'Replace the current session todo list. Each item has content and status pending/in_progress/completed.',
    parameters: {
      type: 'object',
      properties: {
        todos: {
          type: 'array',
          description: 'Complete updated todo list',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              content: { type: 'string' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] }
            },
            required: ['content', 'status']
          }
        }
      },
      required: ['todos']
    },
    async execute(_toolCallId, params) {
      if (!Array.isArray(params.todos)) throw new Error('todos must be an array')
      const normalized: TodoItem[] = params.todos.map((item, index) => {
        const content = typeof item.content === 'string' ? item.content.trim() : ''
        if (content === '') throw new Error(`todos[${index}].content must not be empty`)
        if (!['pending', 'in_progress', 'completed'].includes(item.status)) {
          throw new Error(`todos[${index}].status must be pending / in_progress / completed`)
        }
        return {
          ...(typeof item.id === 'string' && item.id !== '' ? { id: item.id } : {}),
          content,
          status: item.status
        }
      })
      store.write(normalized)
      const text =
        normalized.length === 0
          ? 'Todo list is empty'
          : `Updated todo list:\n${formatTodoList(normalized)}`
      return {
        content: [{ type: 'text', text }],
        details: { count: normalized.length, todos: normalized }
      }
    }
  }
}

import type { AgentTool } from '@kern/agent'
import {
  createGlobTool,
  createGrepTool,
  createLsTool,
  createTodoWriteTool,
  createWebFetchTool,
  type TodoStore
} from '@kern/tools'

export interface OptionalToolsOptions {
  todoStore: TodoStore
}

/** CLI 默认扩展工具集：glob / ls / grep / web_fetch / todo_write。 */
export function createOptionalTools(cwd: string, options: OptionalToolsOptions): AgentTool[] {
  return [
    createGlobTool(cwd),
    createLsTool(cwd),
    createGrepTool(cwd),
    createWebFetchTool(),
    createTodoWriteTool(options.todoStore)
  ]
}

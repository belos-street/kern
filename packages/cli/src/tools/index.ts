import type { AgentTool } from '@kern/agent'
import { createBashTool } from './bash.ts'
import { createEditTool } from './edit.ts'
import { createReadTool } from './read.ts'
import { createWriteTool } from './write.ts'

/** CLI 默认内置工具集：read / write / edit / bash，全部绑定到会话工作目录。 */
export function createTools(cwd: string): AgentTool[] {
  return [createReadTool(cwd), createWriteTool(cwd), createEditTool(cwd), createBashTool(cwd)]
}

export { createBashTool } from './bash.ts'
export { createEditTool } from './edit.ts'
export { createReadTool } from './read.ts'
export { createWriteTool } from './write.ts'
export type { BashToolParams } from './bash.ts'
export type { EditToolParams } from './edit.ts'
export type { ReadToolParams } from './read.ts'
export type { WriteToolParams } from './write.ts'

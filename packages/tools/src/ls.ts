import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentTool } from '@kern/agent'
import { resolveToolPath } from './paths.ts'

export interface LsToolParams {
  path?: string
}

const DEFAULT_LIMIT = 500

export function createLsTool(cwd: string): AgentTool<LsToolParams> {
  return {
    name: 'ls',
    label: 'LS',
    description: 'List files and directories in a directory. Directories end with "/".',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory path (default: working directory)' }
      }
    },
    async execute(_toolCallId, params, signal) {
      if (signal?.aborted) throw new Error('Operation aborted')
      const target = resolveToolPath(cwd, params.path ?? '.')
      if (!existsSync(target)) throw new Error(`Path not found: ${params.path ?? '.'}`)
      if (!statSync(target).isDirectory()) throw new Error(`Not a directory: ${params.path ?? '.'}`)
      const entries = readdirSync(target, { withFileTypes: true })
        .map((entry) => {
          const fullPath = join(target, entry.name)
          let isDirectory = entry.isDirectory()
          if (!isDirectory && entry.isSymbolicLink()) {
            try {
              isDirectory = statSync(fullPath).isDirectory()
            } catch {
              isDirectory = false
            }
          }
          return { name: entry.name, isDirectory }
        })
        .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
      const truncated = entries.length > DEFAULT_LIMIT
      const visible = entries.slice(0, DEFAULT_LIMIT)
      const lines = visible.map((entry) => (entry.isDirectory ? `${entry.name}/` : entry.name))
      if (truncated) lines.push(`… (${entries.length - visible.length} more entries)`)
      return {
        content: [
          { type: 'text', text: lines.length > 0 ? lines.join('\n') : '(empty directory)' }
        ],
        details: { path: target, count: visible.length, total: entries.length, truncated }
      }
    }
  }
}

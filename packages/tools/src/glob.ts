import { existsSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { AgentTool } from '@kern/agent'
import { resolveToolPath } from './paths.ts'

export interface GlobToolParams {
  pattern: string
  path?: string
}

const DEFAULT_LIMIT = 500

export function createGlobTool(cwd: string): AgentTool<GlobToolParams> {
  return {
    name: 'glob',
    label: 'Glob',
    description:
      'Find files matching a glob pattern under the working directory or a subdirectory.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob pattern, e.g. "**/*.ts"' },
        path: { type: 'string', description: 'Base directory (default: working directory)' }
      },
      required: ['pattern']
    },
    async execute(_toolCallId, params, signal) {
      if (signal?.aborted) throw new Error('Operation aborted')
      if (params.pattern.trim() === '') throw new Error('pattern must not be empty')
      const base = resolveToolPath(cwd, params.path ?? '.')
      if (!existsSync(base)) throw new Error(`Path not found: ${params.path ?? '.'}`)
      if (!statSync(base).isDirectory()) throw new Error(`Not a directory: ${params.path ?? '.'}`)

      const matches = Array.from(
        new Bun.Glob(params.pattern).scanSync({ cwd: base, onlyFiles: true })
      )
        .map((item) => relative(cwd, join(base, item)))
        .sort()
      const truncated = matches.length > DEFAULT_LIMIT
      const visible = matches.slice(0, DEFAULT_LIMIT)
      const lines = [...visible]
      if (truncated) lines.push(`… (${matches.length - visible.length} more matches)`)
      return {
        content: [{ type: 'text', text: lines.length > 0 ? lines.join('\n') : '(no matches)' }],
        details: {
          base,
          count: visible.length,
          total: matches.length,
          truncated
        }
      }
    }
  }
}

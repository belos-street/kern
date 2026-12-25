import { readFileSync } from 'node:fs'
import type { AgentTool } from '@kern/agent'
import { resolveToolPath } from './paths.ts'

export interface ReadToolParams {
  path: string
  offset?: number
  limit?: number
}

const DEFAULT_LIMIT = 2000
const MAX_LINE_LENGTH = 2000

export function createReadTool(cwd: string): AgentTool<ReadToolParams> {
  return {
    name: 'read',
    label: 'Read',
    description: 'Read a UTF-8 text file with line numbers. Supports 1-based offset and limit.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'File path, relative to the working directory or absolute'
        },
        offset: { type: 'integer', description: '1-based line number to start from (default 1)' },
        limit: { type: 'integer', description: 'Maximum number of lines to read (default 2000)' }
      },
      required: ['path']
    },
    async execute(_toolCallId, params) {
      const absolutePath = resolveToolPath(cwd, params.path)
      const content = readFileSync(absolutePath, 'utf8')
      const lines = content.split('\n')
      // 末尾换行会多出一个空元素，去掉避免行号虚高。
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
      const totalLines = lines.length

      if (totalLines === 0) {
        return {
          content: [{ type: 'text', text: '(empty file)' }],
          details: { path: absolutePath, lines: 0, totalLines: 0 }
        }
      }

      const offset = params.offset ?? 1
      if (offset < 1) throw new Error(`offset must be >= 1, got ${offset}`)
      const limit = params.limit ?? DEFAULT_LIMIT
      if (limit < 1) throw new Error(`limit must be >= 1, got ${limit}`)

      const selected = lines.slice(offset - 1, offset - 1 + limit)
      if (selected.length === 0) {
        return {
          content: [
            { type: 'text', text: `(no lines at offset ${offset}; file has ${totalLines} lines)` }
          ],
          details: { path: absolutePath, lines: 0, totalLines }
        }
      }

      const formatted = selected.map((line, index) => {
        const lineNumber = offset + index
        const text = line.length > MAX_LINE_LENGTH ? `${line.slice(0, MAX_LINE_LENGTH)}…` : line
        return `${lineNumber}\t${text}`
      })
      const remaining = totalLines - (offset - 1 + selected.length)
      if (remaining > 0) formatted.push(`… (${remaining} more lines)`)

      return {
        content: [{ type: 'text', text: formatted.join('\n') }],
        details: { path: absolutePath, lines: selected.length, totalLines }
      }
    }
  }
}

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { AgentTool } from '@kern/agent'
import { resolveToolPath } from './paths.ts'

export interface WriteToolParams {
  path: string
  content: string
}

export function createWriteTool(cwd: string): AgentTool<WriteToolParams> {
  return {
    name: 'write',
    label: 'Write',
    description:
      'Create or overwrite a file with the given content. Creates missing parent directories.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'File path, relative to the working directory or absolute'
        },
        content: { type: 'string', description: 'Full file content to write' }
      },
      required: ['path', 'content']
    },
    async execute(_toolCallId, params) {
      const absolutePath = resolveToolPath(cwd, params.path)
      mkdirSync(dirname(absolutePath), { recursive: true })
      writeFileSync(absolutePath, params.content, 'utf8')
      const bytes = Buffer.byteLength(params.content, 'utf8')
      return {
        content: [{ type: 'text', text: `Wrote ${bytes} bytes to ${params.path}` }],
        details: { path: absolutePath, bytes }
      }
    }
  }
}

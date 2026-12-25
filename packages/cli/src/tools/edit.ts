import { readFileSync, writeFileSync } from 'node:fs'
import type { AgentTool } from '@kern/agent'
import { resolveToolPath } from './paths.ts'

export interface EditToolParams {
  path: string
  oldText: string
  newText: string
  replaceAll?: boolean
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0
  let index = haystack.indexOf(needle)
  while (index !== -1) {
    count += 1
    index = haystack.indexOf(needle, index + needle.length)
  }
  return count
}

export function createEditTool(cwd: string): AgentTool<EditToolParams> {
  return {
    name: 'edit',
    label: 'Edit',
    description:
      'Replace an exact text occurrence in a file. Fails when oldText is missing or ambiguous; set replaceAll to replace every occurrence.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'File path, relative to the working directory or absolute'
        },
        oldText: { type: 'string', description: 'Exact text to find' },
        newText: { type: 'string', description: 'Replacement text' },
        replaceAll: {
          type: 'boolean',
          description: 'Replace every occurrence instead of requiring a unique match'
        }
      },
      required: ['path', 'oldText', 'newText']
    },
    async execute(_toolCallId, params) {
      if (params.oldText === '') throw new Error('oldText must not be empty')
      const absolutePath = resolveToolPath(cwd, params.path)
      const content = readFileSync(absolutePath, 'utf8')
      const occurrences = countOccurrences(content, params.oldText)
      if (occurrences === 0) throw new Error(`oldText not found in ${params.path}`)
      if (occurrences > 1 && params.replaceAll !== true) {
        throw new Error(
          `oldText appears ${occurrences} times in ${params.path}; include more context or set replaceAll: true`
        )
      }

      const nextContent =
        params.replaceAll === true
          ? content.split(params.oldText).join(params.newText)
          : content.replace(params.oldText, () => params.newText)
      writeFileSync(absolutePath, nextContent, 'utf8')

      const replacements = params.replaceAll === true ? occurrences : 1
      return {
        content: [
          {
            type: 'text',
            text: `Edited ${params.path} (${replacements} replacement${replacements === 1 ? '' : 's'})`
          }
        ],
        details: { path: absolutePath, replacements }
      }
    }
  }
}

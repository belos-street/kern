import { describe, expect, test } from 'bun:test'
import type { Tool, ToolCall } from './types.ts'
import { validateToolArguments } from './validation.ts'

const editTool: Tool = {
  name: 'edit',
  description: 'Edit a file',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      edits: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            oldText: { type: 'string' },
            newText: { type: 'string' },
            occurrences: { type: 'integer' }
          },
          required: ['oldText', 'newText']
        }
      },
      mode: { type: 'string', enum: ['replace', 'append'] }
    },
    required: ['path', 'edits'],
    additionalProperties: false
  }
}

function call(args: Record<string, unknown>): ToolCall {
  return { type: 'toolCall', id: 'call_1', name: 'edit', arguments: args }
}

describe('validateToolArguments', () => {
  test('returns a clone of valid arguments', () => {
    const args = {
      path: '/tmp/a.txt',
      edits: [{ oldText: 'a', newText: 'b', occurrences: 2 }],
      mode: 'replace'
    }
    const result = validateToolArguments<typeof args>(editTool, call(args))
    expect(result).toEqual(args)
    expect(result).not.toBe(args)
    expect(result.edits).not.toBe(args.edits)
  })

  test('reports missing required properties', () => {
    expect(() => validateToolArguments(editTool, call({ path: '/tmp/a.txt' }))).toThrow(
      'edits: missing required property'
    )
  })

  test('reports nested type errors with dotted paths', () => {
    expect(() =>
      validateToolArguments(
        editTool,
        call({ path: '/tmp/a.txt', edits: [{ oldText: 'a', newText: 42 }] })
      )
    ).toThrow('edits.0.newText: expected string, got number')
  })

  test('rejects non-integer values for integer schemas', () => {
    expect(() =>
      validateToolArguments(
        editTool,
        call({ path: '/tmp/a.txt', edits: [{ oldText: 'a', newText: 'b', occurrences: 1.5 }] })
      )
    ).toThrow('edits.0.occurrences: expected integer, got number')
  })

  test('rejects values outside enum', () => {
    expect(() =>
      validateToolArguments(editTool, call({ path: '/tmp/a.txt', edits: [], mode: 'delete' }))
    ).toThrow('mode: expected one of ["replace","append"], got "delete"')
  })

  test('rejects unexpected properties when additionalProperties is false', () => {
    expect(() =>
      validateToolArguments(editTool, call({ path: '/tmp/a.txt', edits: [], extra: true }))
    ).toThrow('root: unexpected property "extra"')
  })

  test('reports non-object root arguments', () => {
    const tool: Tool = { name: 'read', description: 'Read', parameters: { type: 'object' } }
    const badCall: ToolCall = {
      type: 'toolCall',
      id: 'call_1',
      name: 'read',
      arguments: {} as Record<string, unknown>
    }
    Object.defineProperty(badCall, 'arguments', { value: 'not-an-object' })
    expect(() => validateToolArguments(tool, badCall)).toThrow('root: expected object, got string')
  })

  test('surfaces argumentsError from invalid JSON parsing', () => {
    const badCall: ToolCall = {
      type: 'toolCall',
      id: 'call_1',
      name: 'edit',
      arguments: {},
      argumentsError: 'Unexpected end of JSON input'
    }
    expect(() => validateToolArguments(editTool, badCall)).toThrow(
      'Invalid arguments for tool "edit": Unexpected end of JSON input'
    )
  })
})

describe('validation review fixes', () => {
  test('uses own properties for required and additionalProperties', async () => {
    const tool = {
      name: 't',
      description: 't',
      parameters: {
        type: 'object',
        properties: {},
        required: ['toString'],
        additionalProperties: false
      }
    }
    expect(() =>
      validateToolArguments(tool, { type: 'toolCall', id: 'c', name: 't', arguments: {} })
    ).toThrow('missing required property')
    expect(() =>
      validateToolArguments(tool, {
        type: 'toolCall',
        id: 'c',
        name: 't',
        arguments: JSON.parse('{"constructor":123}') as Record<string, unknown>
      })
    ).toThrow('unexpected property "constructor"')
  })

  test('compares object enum values deeply and rejects unknown schema types', async () => {
    const enumTool = {
      name: 't',
      description: 't',
      parameters: { type: 'object', properties: { x: { enum: [{ a: 1 }] } } }
    }
    expect(
      validateToolArguments(enumTool, {
        type: 'toolCall',
        id: 'c',
        name: 't',
        arguments: { x: { a: 1 } }
      })
    ).toEqual({ x: { a: 1 } })
    const badType = {
      name: 't',
      description: 't',
      parameters: { type: 'object', properties: { x: { type: 'strng' } } }
    }
    expect(() =>
      validateToolArguments(badType, {
        type: 'toolCall',
        id: 'c',
        name: 't',
        arguments: { x: 'abc' }
      })
    ).toThrow('expected strng')
  })
})

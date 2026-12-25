/**
 * 工具参数校验：对 JSON Schema 的极简子集做严格校验。
 * 支持 type / properties / required / items / enum / additionalProperties，
 * 不做过度的类型转换，模型传错类型时返回可读错误让模型重试。
 */

import type { Tool, ToolCall } from './types.ts'

type Schema = Record<string, unknown>

function describeType(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

function matchesType(value: unknown, type: unknown): boolean {
  if (Array.isArray(type)) return type.some((item) => matchesType(value, item))
  switch (type) {
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number'
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'array':
      return Array.isArray(value)
    case 'object':
      return typeof value === 'object' && value !== null && !Array.isArray(value)
    case 'null':
      return value === null
    default:
      return true
  }
}

function childPath(parent: string, segment: string | number): string {
  return parent === '' ? String(segment) : `${parent}.${segment}`
}

function validateValue(value: unknown, schema: Schema, path: string, errors: string[]): void {
  const displayPath = path === '' ? 'root' : path

  if (Array.isArray(schema.enum) && !schema.enum.some((item) => item === value)) {
    errors.push(
      `${displayPath}: expected one of ${JSON.stringify(schema.enum)}, got ${JSON.stringify(value)}`
    )
    return
  }

  if (schema.type !== undefined && !matchesType(value, schema.type)) {
    const expected = Array.isArray(schema.type) ? schema.type.join(' | ') : String(schema.type)
    errors.push(`${displayPath}: expected ${expected}, got ${describeType(value)}`)
    return
  }

  if (Array.isArray(value) && schema.items !== undefined) {
    const itemsSchema = schema.items as Schema
    for (let index = 0; index < value.length; index++) {
      validateValue(value[index], itemsSchema, childPath(path, index), errors)
    }
    return
  }

  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    const properties = (schema.properties ?? {}) as Record<string, Schema>

    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key !== 'string') continue
        if (!(key in record) || record[key] === undefined) {
          errors.push(`${childPath(path, key)}: missing required property`)
        }
      }
    }

    for (const [key, propertySchema] of Object.entries(properties)) {
      if (key in record && record[key] !== undefined) {
        validateValue(record[key], propertySchema, childPath(path, key), errors)
      }
    }

    if (schema.additionalProperties === false) {
      for (const key of Object.keys(record)) {
        if (!(key in properties)) {
          errors.push(`${displayPath}: unexpected property "${key}"`)
        }
      }
    }
  }
}

/**
 * 按工具的 JSON Schema 校验参数，返回一份克隆后的参数（避免工具修改 transcript）。
 * 校验失败抛出带路径的错误，由 Agent Loop 转成 isError 的工具结果。
 */
export function validateToolArguments<T = Record<string, unknown>>(
  tool: Tool,
  toolCall: ToolCall
): T {
  if (toolCall.argumentsError) {
    throw new Error(`Invalid arguments for tool "${toolCall.name}": ${toolCall.argumentsError}`)
  }

  const args = structuredClone(toolCall.arguments)
  const errors: string[] = []
  validateValue(args, tool.parameters as Schema, '', errors)

  if (errors.length > 0) {
    const details = errors.map((error) => `  - ${error}`).join('\n')
    throw new Error(
      `Validation failed for tool "${toolCall.name}":\n${details}\n\nReceived arguments:\n${JSON.stringify(toolCall.arguments, null, 2)}`
    )
  }

  return args as T
}

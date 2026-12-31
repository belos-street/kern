import type { McpToolInfo } from './types.ts'

export interface SanitizedMcpSchema {
  schema: Record<string, unknown>
  warnings: string[]
}

const UNSUPPORTED_KEYWORDS = new Set([
  'anyOf',
  'oneOf',
  'allOf',
  'not',
  '$ref',
  '$defs',
  'definitions',
  'if',
  'then',
  'else',
  'patternProperties',
  'oneOf'
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeNode(
  node: unknown,
  path: string,
  toolName: string,
  warnings: string[]
): Record<string, unknown> {
  if (!isRecord(node)) {
    warnings.push(`MCP tool "${toolName}" schema at ${path} is not an object; using empty schema`)
    return {}
  }
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(node)) {
    if (UNSUPPORTED_KEYWORDS.has(key)) {
      warnings.push(
        `MCP tool "${toolName}" schema at ${path} uses unsupported keyword "${key}"; relaxed validation`
      )
    }
  }
  if (typeof node.type === 'string') {
    out.type = node.type
  } else if (Array.isArray(node.type) && node.type.every((item) => typeof item === 'string')) {
    out.type = [...node.type]
  } else if (node.type !== undefined) {
    warnings.push(`MCP tool "${toolName}" schema at ${path} has invalid type; ignored`)
  }
  if (Array.isArray(node.enum)) out.enum = [...node.enum]
  if (Array.isArray(node.required) && node.required.every((item) => typeof item === 'string')) {
    out.required = [...node.required]
  } else if (node.required !== undefined) {
    warnings.push(`MCP tool "${toolName}" schema at ${path} has invalid required; ignored`)
  }
  if (node.additionalProperties === false || node.additionalProperties === true) {
    out.additionalProperties = node.additionalProperties
  } else if (node.additionalProperties !== undefined) {
    warnings.push(
      `MCP tool "${toolName}" schema at ${path} uses unsupported additionalProperties object; ignored`
    )
  }
  if (isRecord(node.properties)) {
    const properties: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(node.properties)) {
      properties[key] = sanitizeNode(value, `${path}.properties.${key}`, toolName, warnings)
    }
    out.properties = properties
  }
  if (node.items !== undefined) {
    out.items = sanitizeNode(node.items, `${path}.items`, toolName, warnings)
  }
  if (typeof node.description === 'string') out.description = node.description
  if (node.default !== undefined) out.default = node.default
  void path
  return out
}

export function sanitizeMcpInputSchema(
  schema: McpToolInfo['inputSchema'],
  toolName: string
): SanitizedMcpSchema {
  const warnings: string[] = []
  const sanitized = sanitizeNode(
    schema ?? { type: 'object', properties: {} },
    'root',
    toolName,
    warnings
  )
  if (sanitized.type === undefined) sanitized.type = 'object'
  if (!isRecord(sanitized.properties) && sanitized.type === 'object') {
    sanitized.properties = {}
  }
  return { schema: sanitized, warnings }
}

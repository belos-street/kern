import type { AgentToolResult } from '@kern/agent'

export interface McpServerConfig {
  command: string
  args?: string[]
  env?: Record<string, string>
}

export interface McpClientOptions {
  name?: string
  cwd?: string
  requestTimeoutMs?: number
  onStderr?: (line: string) => void
}

export interface McpToolInfo {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

export interface McpContentItem {
  type: string
  text?: string
  [key: string]: unknown
}

export interface McpCallToolResult {
  content?: McpContentItem[]
  isError?: boolean
  [key: string]: unknown
}

export type McpToolResultDetails = {
  server: string
  tool: string
  raw: McpCallToolResult
  content: AgentToolResult['content']
}

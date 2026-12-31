import type { AgentTool, AgentToolResult } from '@kern/agent'
import type { McpStdioClient } from './client.ts'
import type { McpToolInfo } from './types.ts'

export function mcpToolToAgentTool(client: McpStdioClient, tool: McpToolInfo): AgentTool {
  const parameters: Record<string, unknown> =
    tool.inputSchema && typeof tool.inputSchema === 'object'
      ? tool.inputSchema
      : { type: 'object', properties: {} }
  return {
    name: tool.name,
    label: `MCP(${client.name}): ${tool.name}`,
    description: tool.description ?? `MCP tool ${tool.name} from ${client.name}`,
    parameters,
    async execute(_toolCallId, params, signal): Promise<AgentToolResult> {
      const raw = await client.callTool(tool.name, params as Record<string, unknown>, signal)
      const content: AgentToolResult['content'] = []
      if (!Array.isArray(raw.content)) {
        content.push({ type: 'text', text: JSON.stringify(raw).slice(0, 2000) })
      } else {
        for (const item of raw.content) {
          if (item && item.type === 'text' && typeof item.text === 'string') {
            content.push({ type: 'text', text: item.text })
          } else {
            content.push({ type: 'text', text: JSON.stringify(item) })
          }
        }
      }
      if (content.length === 0) content.push({ type: 'text', text: '' })
      return {
        content,
        details: { server: client.name, tool: tool.name, raw, content },
        isError: raw.isError === true
      }
    }
  }
}

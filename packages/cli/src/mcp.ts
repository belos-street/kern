import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { AgentTool } from '@kern/agent'
import {
  McpStdioClient,
  mcpToolToAgentTool,
  sanitizeMcpInputSchema,
  type McpServerConfig
} from '@kern/mcp'

export interface McpConfigEntry {
  name: string
  config: McpServerConfig
}

export interface ParsedMcpConfig {
  servers: McpConfigEntry[]
  warnings: string[]
}

export interface McpRuntime {
  clients: McpStdioClient[]
  tools: AgentTool[]
  warnings: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseMcpConfig(value: unknown, sourcePath: string): ParsedMcpConfig {
  const servers: McpConfigEntry[] = []
  const warnings: string[] = []
  if (!isRecord(value) || !isRecord(value.servers)) {
    return { servers, warnings: [`Warning: 忽略无效 MCP 配置 ${sourcePath}: 缺少 servers 对象`] }
  }
  for (const [name, raw] of Object.entries(value.servers)) {
    const prefix = `Warning: 跳过无效 MCP server "${name}" (${sourcePath})`
    if (name.trim() === '' || !isRecord(raw)) {
      warnings.push(`${prefix}: 配置必须是对象`)
      continue
    }
    if (typeof raw.command !== 'string' || raw.command.trim() === '') {
      warnings.push(`${prefix}: command 必须是非空字符串`)
      continue
    }
    let args: string[] | undefined
    if (raw.args !== undefined) {
      if (!Array.isArray(raw.args) || raw.args.some((item) => typeof item !== 'string')) {
        warnings.push(`${prefix}: args 必须是字符串数组`)
        continue
      }
      args = [...raw.args]
    }
    let env: Record<string, string> | undefined
    if (raw.env !== undefined) {
      if (!isRecord(raw.env) || Object.values(raw.env).some((item) => typeof item !== 'string')) {
        warnings.push(`${prefix}: env 必须是 string -> string 对象`)
        continue
      }
      env = Object.fromEntries(Object.entries(raw.env).map(([key, item]) => [key, String(item)]))
    }
    servers.push({
      name,
      config: {
        command: raw.command,
        ...(args !== undefined ? { args } : {}),
        ...(env !== undefined ? { env } : {})
      }
    })
  }
  return { servers, warnings }
}

export interface LoadMcpRuntimeOptions {
  onStderr?: (serverName: string, line: string) => void
}

export async function loadMcpRuntime(
  cwd: string,
  options: LoadMcpRuntimeOptions = {}
): Promise<McpRuntime> {
  const configPath = resolve(join(cwd, '.kern', 'mcp.json'))
  if (!existsSync(configPath) || !statSync(configPath).isFile()) {
    return { clients: [], tools: [], warnings: [] }
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(readFileSync(configPath, 'utf8'))
  } catch (error) {
    return {
      clients: [],
      tools: [],
      warnings: [
        `Warning: MCP 配置 JSON 解析失败 ${configPath}: ${error instanceof Error ? error.message : String(error)}`
      ]
    }
  }
  const parsed = parseMcpConfig(parsedJson, configPath)
  const clients: McpStdioClient[] = []
  const tools: AgentTool[] = []
  const warnings = [...parsed.warnings]
  for (const entry of parsed.servers) {
    const client = new McpStdioClient(entry.config, {
      name: entry.name,
      cwd,
      onStderr: (line) => {
        if (options.onStderr) options.onStderr(entry.name, line)
        else process.stderr.write(`[mcp:${entry.name}] ${line}\n`)
      }
    })
    try {
      await client.connect()
      const serverTools = client.getTools()
      for (const tool of serverTools) {
        if (tools.some((existing) => existing.name === tool.name)) {
          warnings.push(`Warning: MCP 工具重名，已跳过来自 ${entry.name} 的 ${tool.name}`)
          continue
        }
        const sanitized = sanitizeMcpInputSchema(tool.inputSchema, tool.name)
        for (const warning of sanitized.warnings) warnings.push(`Warning: ${warning}`)
        tools.push(
          mcpToolToAgentTool(client, {
            ...tool,
            inputSchema: sanitized.schema
          })
        )
      }
      clients.push(client)
    } catch (error) {
      await client.close().catch(() => {})
      warnings.push(
        `Warning: 加载 MCP server "${entry.name}" 失败: ${error instanceof Error ? error.message : String(error)}`
      )
    }
  }
  return { clients, tools, warnings }
}

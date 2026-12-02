import { z } from 'zod'
import type { RegisteredTool, ToolContext } from '@/core/context.ts'
import type { ToolResult } from '@/core/protocol.ts'

/**
 * 作者侧工具定义（Zod 糖）。core 协议层以 JSON Schema 为唯一真源；
 * defineTool 负责 Zod → JSON Schema 转换与 validate 编译（design 05 §7）。
 */
export interface ToolDefinition<TInput> {
  name: string
  description: string
  inputSchema: z.ZodType<TInput>
  timeoutMs: number
  concurrencySafe: boolean
  requiresApproval?: boolean
  sideEffect?: 'idempotent' | 'non-idempotent'
  tags?: string[]
  execute(input: TInput, ctx: ToolContext): Promise<ToolResult>
}

/** 把作者侧 ToolDefinition 规范化为 core 唯一接受的 RegisteredTool。 */
export function defineTool<TInput>(def: ToolDefinition<TInput>): RegisteredTool {
  const jsonSchema = z.toJSONSchema(def.inputSchema) as Record<string, unknown>
  return {
    spec: {
      name: def.name,
      description: def.description,
      jsonSchema,
      tags: def.tags
    },
    validate(input) {
      const result = def.inputSchema.safeParse(input)
      return result.success
        ? { ok: true, value: result.data }
        : { ok: false, error: result.error.message }
    },
    timeoutMs: def.timeoutMs,
    concurrencySafe: def.concurrencySafe,
    requiresApproval: def.requiresApproval,
    sideEffect: def.sideEffect,
    tags: def.tags,
    execute: (input, ctx) => def.execute(input as TInput, ctx)
  }
}

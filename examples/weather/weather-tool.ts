import { z } from 'zod'
import { okResult } from '@/core/state.ts'
import type { KernelPlugin } from '@/core/hooks.ts'
import { defineTool } from '@/tools/define-tool.ts'

/**
 * 天气查询工具（T0 示例实例，非内置插件）。v0.1 用确定性 mock 天气服务保证录制回放可离线复现；
 * 真实 API 接入只需替换 execute 内的 fetch（保持 ToolResult 契约不变）。
 */
export function weatherPlugin(): KernelPlugin {
  const tool = defineTool({
    name: 'query_weather',
    description: '查询中国城市实时天气。输入城市名（中文），返回温度、天气现象与风力。',
    inputSchema: z
      .object({
        city: z.string().describe('城市名，如「杭州」')
      })
      .strict(),
    timeoutMs: 10_000,
    concurrencySafe: true,
    sideEffect: 'idempotent',
    async execute({ city }) {
      const report = {
        city,
        temperature: '22°C',
        condition: '晴',
        wind: '东南风 3 级',
        humidity: '45%'
      }
      return okResult(JSON.stringify(report))
    }
  })

  return {
    name: 'weather',
    setup(ctx) {
      ctx.registerTool(tool)
    }
  }
}

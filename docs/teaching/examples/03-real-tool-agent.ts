/**
 * 实验 03：接真实模型跑一个自定义工具（需要 .env 或本地模型服务）
 *
 * 运行方法（在 kern 仓库根目录执行）：
 *   # 方式 A：使用仓库 .env 里的云端配置（OPENAI_API_KEY / OPENAI_BASE_URL / DEFAULT_MODEL）
 *   bun run docs/teaching/examples/03-real-tool-agent.ts
 *
 *   # 方式 B：使用本地 LM Studio（默认模型 qwen/qwen4-35b-a3b）
 *   bun run docs/teaching/examples/03-real-tool-agent.ts --local
 *
 * 带 --local 时会自动不传 Authorization，避免把云端密钥发给本地服务。
 */
import {
  createModels,
  openaiCompatibleModel,
  openaiCompatibleProvider
} from '../../../packages/ai/src/index.ts'
import { loadEnvFiles } from '../../../packages/cli/src/index.ts'
import { Agent, type AgentTool } from '../../../packages/agent/src/index.ts'

loadEnvFiles() // 显式加载 .env（Bun 在仓库根目录运行时通常也已自动加载）

const useLocal = process.argv.includes('--local')
const baseUrl = useLocal
  ? (process.env.LOCAL_BASE_URL ?? 'http://127.0.0.1:1234/v1')
  : (process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1')
const modelId = useLocal
  ? (process.env.LOCAL_MODEL ?? 'qwen/qwen4-35b-a3b')
  : (process.env.KERN_MODEL ?? process.env.DEFAULT_MODEL ?? 'gpt-4o-mini')
const apiKey = useLocal ? '' : (process.env.OPENAI_API_KEY ?? '')

// 1. 自定义一个查天气工具（演示数据写死，真实项目可在这里 fetch 天气 API）
const weatherTool: AgentTool<{ city: string }> = {
  name: 'get_weather',
  label: '查询天气',
  description: '查询指定城市当前的天气与温度',
  parameters: {
    type: 'object',
    properties: { city: { type: 'string', description: '城市名，例如 北京、上海、杭州' } },
    required: ['city']
  },
  async execute(_toolCallId, params) {
    const fakeData: Record<string, string> = {
      北京: '晴，18°C，微风',
      上海: '多云，21°C',
      杭州: '小雨，17°C'
    }
    const text = fakeData[params.city] ?? `${params.city}：晴，22°C（模拟数据）`
    return { content: [{ type: 'text', text }], details: { city: params.city } }
  }
}

// 2. 组装 Provider 与 Agent（和 packages/cli 里做的是同一套事）
const config = { baseUrl, apiKey }
const provider = openaiCompatibleProvider(config)
const models = createModels([provider])
const model = openaiCompatibleModel(modelId, config)

console.log(`模型: ${model.provider}/${model.id}，端点: ${baseUrl}`)

const agent = new Agent({
  initialState: {
    systemPrompt: '你是天气助手。用户问天气时必须先调用 get_weather 工具，不要凭空编造。',
    model,
    tools: [weatherTool]
  },
  streamFn: (m, c, o) => models.stream(m, c, o)
})

agent.subscribe((event) => {
  if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
    process.stdout.write(event.assistantMessageEvent.delta)
  } else if (event.type === 'tool_execution_start') {
    console.log(`\n[调用工具] ${event.toolName}(${JSON.stringify(event.args)})`)
  } else if (event.type === 'tool_execution_end') {
    console.log(`[工具返回] isError=${event.isError}`)
  }
})

await agent.prompt('北京和杭州现在天气怎么样？对比一下哪里更适合出门散步。')
process.stdout.write('\n')

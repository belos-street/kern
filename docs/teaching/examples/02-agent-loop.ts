/**
 * 实验 02：认识 @kern/agent 的循环与工具调用（纯离线，用 faux 剧本驱动）
 *
 * 运行方法（在 kern 仓库根目录执行）：
 *   bun run docs/teaching/examples/02-agent-loop.ts
 *
 * 剧本设计：
 *   第 1 轮模型响应：模型不直接回答，而是提出一个工具调用（add(a=17, b=25)）
 *   Kern 自动执行 add 工具，把结果 42 作为 toolResult 塞回对话
 *   第 2 轮模型响应：模型看到工具结果，输出最终文本回答
 */
import { fauxModel, fauxProvider } from '../../../packages/ai/src/index.ts'
import { Agent, type AgentTool } from '../../../packages/agent/src/index.ts'

// 1. 定义一个工具：JSON Schema 描述参数 + execute 函数真正干活
const addTool: AgentTool<{ a: number; b: number }> = {
  name: 'add',
  label: '加法器',
  description: '计算两个整数相加，返回精确结果',
  parameters: {
    type: 'object',
    properties: {
      a: { type: 'integer', description: '第一个加数' },
      b: { type: 'integer', description: '第二个加数' }
    },
    required: ['a', 'b']
  },
  async execute(_toolCallId, params) {
    const sum = params.a + params.b
    return {
      content: [{ type: 'text', text: String(sum) }], // content 是给模型看的
      details: { a: params.a, b: params.b, sum } // details 是给 UI / 程序看的
    }
  }
}

// 2. faux 剧本：第 1 次请求调 add 工具，第 2 次请求回答最终结果
const provider = fauxProvider({
  responses: [
    {
      content: [{ type: 'toolCall', id: 'call_add_1', name: 'add', arguments: { a: 17, b: 25 } }]
    },
    {
      content: [{ type: 'text', text: '17 加 25 等于 42。' }]
    }
  ]
})

// 3. 创建 Agent：给它工具、模型、初始 systemPrompt 和 streamFn
const agent = new Agent({
  initialState: {
    systemPrompt: '遇到算术问题优先使用工具计算。',
    model: fauxModel(),
    tools: [addTool]
  },
  streamFn: (model, context, options) => provider.stream(model, context, options)
})

// 4. 订阅事件：UI / CLI 就是靠这些事件知道「模型开始打字了」「工具开始跑了」
agent.subscribe((event) => {
  switch (event.type) {
    case 'agent_start':
      console.log('▶ agent_start：一次任务开始')
      break
    case 'turn_start':
      console.log('  ▸ turn_start：新一轮「模型响应 + 工具执行」开始')
      break
    case 'message_update':
      if (event.assistantMessageEvent.type === 'text_delta') {
        process.stdout.write(event.assistantMessageEvent.delta)
      }
      break
    case 'message_end':
      if (event.message.role === 'assistant') console.log('\n  [message_end] 助手消息完成')
      break
    case 'tool_execution_start':
      console.log(`  🔧 tool_execution_start: ${event.toolName}(${JSON.stringify(event.args)})`)
      break
    case 'tool_execution_end':
      console.log(`  ✅ tool_execution_end: isError=${event.isError}，耗时 ${event.durationMs}ms`)
      break
    case 'turn_end':
      console.log(`  ◂ turn_end：本回合共产出 ${event.toolResults.length} 条工具结果`)
      break
    case 'agent_end':
      console.log('■ agent_end：任务结束，没有更多工具要执行了')
      break
  }
})

await agent.prompt('帮我算一下 17 + 25 等于多少？')
console.log(
  `\n最终 state.messages 共 ${agent.state.messages.length} 条（user / assistant / toolResult / assistant）`
)

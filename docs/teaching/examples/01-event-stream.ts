/**
 * 实验 01：认识 @kern/ai 的事件流（纯离线，无需 API Key、无需网络）
 *
 * 运行方法（在 kern 仓库根目录执行）：
 *   bun run docs/teaching/examples/01-event-stream.ts
 *
 * 你会看到：模型流不是一次性返回一整句话，而是先 start、再不断吐 delta、最后 done。
 */
import { fauxModel, fauxProvider } from '../../../packages/ai/src/index.ts'

// 1. 准备一个「假模型」（faux Provider）：不用真连大模型，按我们写的剧本输出流式事件。
//    真实项目里把 fauxProvider 换成 openaiCompatibleProvider 即可，后面代码完全一样。
const provider = fauxProvider({
  responses: [
    {
      content: [{ type: 'text', text: '你好，我是 Kern！' }],
      chunkSize: 3 // 每次流式吐出 3 个字符，方便观察增量
    }
  ]
})

// 2. 发起一次流式调用：返回的是 EventStream，既能 for await 迭代，也能 await .result() 拿最终消息。
const model = fauxModel()
const stream = provider.stream(model, {
  systemPrompt: '你是一个简洁的助手。',
  messages: [{ role: 'user', content: '打个招呼吧', timestamp: Date.now() }]
})

console.log('--- 开始消费流式事件 ---')
for await (const event of stream) {
  // 把 partial 隐藏掉只看事件本身携带的信息，阅读更清楚
  if (event.type === 'text_delta') {
    console.log(`[${event.type}] 新增文本: "${event.delta}"`)
  } else if (
    event.type === 'start' ||
    event.type === 'text_start' ||
    event.type === 'text_end' ||
    event.type === 'done'
  ) {
    console.log(`[${event.type}]`)
  }
}

// 3. result() 永远能拿到这一条助手响应的最终完整消息（即使你在循环之后调用）。
const finalMessage = await stream.result()
console.log('--- 最终完整消息 ---')
console.log(`stopReason: ${finalMessage.stopReason}`)
console.log(
  `文本内容: ${finalMessage.content.map((b) => (b.type === 'text' ? b.text : '')).join('')}`
)

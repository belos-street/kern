// Demo 01 — 验证 doc/04 §3/§5：SSE 分片 → tool-call 聚合协议可行性。
// spike 未覆盖 SSE 解析与分片聚合（model-finish.ts 只测 finishReason 映射）。
// 本脚本按文档签名实现最小聚合器，用构造的 SSE fixture 断言关键规则：
//   1. index 分片聚合，乱序/交错到达仍还原完整 ToolCall
//   2. tool-call-started 在参数流完之前发出（id+name 已知即发）
//   3. finish_reason='stop' 但聚合出 tool-call → 'tool-calls'
//   4. finish_reason='error' → 抛 ProviderError，不当正常回答
//   5. 'length' + 半截 JSON → 不 yield tool-call，抛截断错误
//   6. usage-only chunk（choices: []）不崩溃，usage 只 yield 一次
// 运行：bun run 01-sse-tool-aggregation.ts

type ToolCall = { id: string; name: string; input: unknown }

type ModelChunk =
  | { type: 'text-delta'; delta: string }
  | { type: 'tool-call-started'; toolCallId: string; name: string }
  | { type: 'tool-call'; call: ToolCall }
  | { type: 'usage'; usage: { inputTokens: number; outputTokens: number } }
  | { type: 'done'; finishReason: string }

type SseToolDelta = {
  index: number
  id?: string
  function?: { name?: string; arguments?: string }
}

class ProviderError extends Error {
  constructor(
    message: string,
    readonly kind: 'retryable' | 'fatal' | 'context-overflow'
  ) {
    super(message)
    this.name = 'ProviderError'
  }
}

// 文档 04 §3：聚合器必须返回 complete 标记，禁止把半截 JSON 猜成完整入参
class ToolCallAggregator {
  private readonly slots = new Map<
    number,
    { id?: string; name?: string; args: string; started: boolean }
  >()

  push(deltas: SseToolDelta[]): ModelChunk[] {
    const out: ModelChunk[] = []
    for (const delta of deltas) {
      let slot = this.slots.get(delta.index)
      if (slot === undefined) {
        slot = { args: '', started: false }
        this.slots.set(delta.index, slot)
      }
      if (delta.id !== undefined) slot.id = delta.id
      if (delta.function?.name !== undefined) slot.name = delta.function.name
      if (delta.function?.arguments !== undefined) {
        slot.args += delta.function.arguments
      }
      if (!slot.started && slot.id !== undefined && slot.name !== undefined) {
        slot.started = true
        out.push({
          type: 'tool-call-started',
          toolCallId: slot.id,
          name: slot.name
        })
      }
    }
    return out
  }

  done(): { calls: ToolCall[]; complete: boolean } {
    const calls: ToolCall[] = []
    let complete = true
    for (const index of [...this.slots.keys()].sort((a, b) => a - b)) {
      const slot = this.slots.get(index)!
      if (slot.id === undefined || slot.name === undefined) {
        complete = false
        continue
      }
      try {
        calls.push({
          id: slot.id,
          name: slot.name,
          input: JSON.parse(slot.args) as unknown
        })
      } catch {
        complete = false
      }
    }
    return { calls, complete }
  }
}

function normalizeFinishReason(raw: string, hasToolCalls: boolean): string {
  if (raw === 'error') {
    throw new ProviderError('finishReason=error', 'fatal')
  }
  if (raw === 'tool_calls') return 'tool-calls'
  if (raw === 'length') return 'length'
  if (raw === 'content_filter') return 'content-filter'
  if (raw === 'stop') return hasToolCalls ? 'tool-calls' : 'stop'
  throw new ProviderError(`unknown finish reason: ${raw}`, 'fatal')
}

// 文档 04 §5 草图的最小可运行版：SSE chunk 序列 → ModelChunk 流
async function* providerStream(
  sseChunks: Array<Record<string, unknown>>
): AsyncGenerator<ModelChunk> {
  const aggregator = new ToolCallAggregator()
  let usage: { inputTokens: number; outputTokens: number } | undefined
  let lastFinish = 'stop'

  for (const chunk of sseChunks) {
    const choices = (chunk.choices ?? []) as Array<Record<string, unknown>>
    if (choices[0]?.finish_reason) {
      lastFinish = choices[0].finish_reason as string
    }
    for (const choice of choices) {
      const delta = choice.delta as Record<string, unknown> | undefined
      if (typeof delta?.content === 'string') {
        yield { type: 'text-delta', delta: delta.content }
      }
      if (Array.isArray(delta?.tool_calls)) {
        for (const ev of aggregator.push(delta.tool_calls as SseToolDelta[])) {
          yield ev
        }
      }
    }
    const rawUsage = chunk.usage as { prompt_tokens: number; completion_tokens: number } | undefined
    if (rawUsage) {
      usage = {
        inputTokens: rawUsage.prompt_tokens,
        outputTokens: rawUsage.completion_tokens
      }
    }
  }

  const { calls, complete } = aggregator.done()
  const reason = normalizeFinishReason(lastFinish, calls.length > 0)
  if (reason === 'length' && !complete) {
    throw new ProviderError('truncated tool call', 'fatal')
  }
  for (const call of calls) yield { type: 'tool-call', call }
  if (usage) yield { type: 'usage', usage }
  yield { type: 'done', finishReason: reason }
}

async function collect(chunks: Array<Record<string, unknown>>): Promise<ModelChunk[]> {
  const out: ModelChunk[] = []
  for await (const c of providerStream(chunks)) out.push(c)
  return out
}

function assert(cond: boolean, label: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${label}`)
  console.log(`  ok - ${label}`)
}

// fixture：两个并行 tool call，参数各拆 3 片、交错到达
const interleaved: Array<Record<string, unknown>> = [
  {
    choices: [
      {
        delta: {
          tool_calls: [
            {
              index: 0,
              id: 'call_a',
              function: { name: 'read', arguments: '{"pa' }
            }
          ]
        }
      }
    ]
  },
  {
    choices: [
      {
        delta: {
          tool_calls: [
            {
              index: 1,
              id: 'call_b',
              function: { name: 'grep', arguments: '{"q' }
            }
          ]
        }
      }
    ]
  },
  {
    choices: [
      {
        delta: {
          tool_calls: [
            { index: 0, function: { arguments: 'th":"src/a.ts"}' } },
            { index: 1, function: { arguments: 'uery":"TODO"}' } }
          ]
        }
      }
    ]
  },
  { choices: [{ delta: {}, finish_reason: 'stop' }] },
  { choices: [], usage: { prompt_tokens: 120, completion_tokens: 45 } }
]

console.log('[1] 交错分片聚合 + started 提前 + stop→tool-calls + usage')
const events = await collect(interleaved)
const started = events.filter((e) => e.type === 'tool-call-started')
const calls = events.filter((e) => e.type === 'tool-call')
assert(started.length === 2, '两个 tool-call-started 在参数完成前发出')
assert(events.indexOf(started[0]) < events.indexOf(calls[0]), 'started 先于完整 tool-call')
assert(calls.length === 2, '聚合出两个完整 ToolCall')
assert(
  JSON.stringify((calls[0] as { call: ToolCall }).call.input) === '{"path":"src/a.ts"}',
  'index 0 参数还原正确'
)
assert(
  JSON.stringify((calls[1] as { call: ToolCall }).call.input) === '{"query":"TODO"}',
  'index 1 参数还原正确'
)
const done = events.at(-1) as { type: 'done'; finishReason: string }
assert(done.finishReason === 'tool-calls', 'stop 但带 tool_calls → tool-calls')
assert(
  events.filter((e) => e.type === 'usage').length === 1,
  'usage-only chunk（choices:[]）正常处理且只 yield 一次'
)

console.log('[2] finishReason=error 必须抛 ProviderError')
let threw = false
try {
  await collect([{ choices: [{ delta: {}, finish_reason: 'error' }] }])
} catch (err) {
  threw = err instanceof ProviderError
}
assert(threw, 'error finish 不当作正常回答')

console.log('[3] length + 半截 JSON 不 yield tool-call')
threw = false
let leaked = false
try {
  for await (const c of providerStream([
    {
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: 'call_x',
                function: {
                  name: 'edit',
                  arguments: '{"path":"a.ts","from":"Hel'
                }
              }
            ]
          }
        }
      ]
    },
    { choices: [{ delta: {}, finish_reason: 'length' }] }
  ])) {
    if (c.type === 'tool-call') leaked = true
  }
} catch (err) {
  threw = err instanceof ProviderError
}
assert(threw && !leaked, '截断入参被拒绝，无半截 tool-call 泄漏')

console.log('[4] 纯文本流 + content_filter 映射')
const textEvents = await collect([
  { choices: [{ delta: { content: '你好' } }] },
  { choices: [{ delta: { content: '，杭州' } }] },
  { choices: [{ delta: {}, finish_reason: 'content_filter' }] }
])
assert(textEvents.filter((e) => e.type === 'text-delta').length === 2, 'text-delta 原样透传')
assert(
  (textEvents.at(-1) as { finishReason: string }).finishReason === 'content-filter',
  'content_filter → content-filter'
)

console.log('\nDEMO 01 PASS: 04 的 SSE 聚合协议可按文档实现，边界规则全部成立')

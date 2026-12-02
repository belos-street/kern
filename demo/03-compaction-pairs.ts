// Demo 03 — 验证 doc/06 §4 + doc/03 §7 试金石 #6：上下文压缩的硬约束可实现。
// spike 没有 compaction 测试；这是文档自认「最难、最能暴露 transformInput 缺口」的用例。
// 本脚本实现规则版压缩（transformInput 请求视图语义），断言：
//   1. 成对删除：压缩后 tool_use / tool_result 仍一一配对（API 硬约束）
//   2. system prompt 永不压缩
//   3. 视图语义：canonical 历史不被写回（崩溃恢复 / 审计看到全量）
//   4. 前缀稳定：瘦身路径下消息位置与 assistant/user 内容逐字不变（prompt cache）
//   5. 反例：单删 tool_result 一侧 → 配对校验立即报错（高频 bug 防线）
// 运行：bun run 03-compaction-pairs.ts

type ToolCall = { id: string; name: string; input: unknown }

type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool-use'; call: ToolCall }

type Message =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: ContentBlock[] }
  | { role: 'tool'; toolCallId: string; content: string }

// 文档 06 §4：单删一侧 API 直接报错——配对校验是压缩的验收器
function assertPairing(messages: Message[]): void {
  const useIds: string[] = []
  const usePosition = new Map<string, number>()
  messages.forEach((msg, index) => {
    if (msg.role === 'assistant') {
      for (const block of msg.content) {
        if (block.type === 'tool-use') {
          if (usePosition.has(block.call.id)) {
            throw new Error(`duplicate tool_use: ${block.call.id}`)
          }
          useIds.push(block.call.id)
          usePosition.set(block.call.id, index)
        }
      }
    }
  })
  const resultIds: string[] = []
  messages.forEach((msg, index) => {
    if (msg.role === 'tool') {
      if (resultIds.includes(msg.toolCallId)) {
        throw new Error(`duplicate tool_result: ${msg.toolCallId}`)
      }
      resultIds.push(msg.toolCallId)
      const useAt = usePosition.get(msg.toolCallId)
      if (useAt === undefined) {
        throw new Error(`orphan tool_result: ${msg.toolCallId}`)
      }
      if (useAt > index) {
        throw new Error(`tool_result before tool_use: ${msg.toolCallId}`)
      }
    }
  })
  for (const id of useIds) {
    if (!resultIds.includes(id)) {
      throw new Error(`orphan tool_use (missing tool_result): ${id}`)
    }
  }
}

function sizeOf(messages: Message[]): number {
  return JSON.stringify(messages).length
}

// 按 user 消息切分 turn 段；system 独立成段且永不压缩
function segmentTurns(messages: Message[]): Message[][] {
  const segments: Message[][] = []
  let current: Message[] = []
  for (const msg of messages) {
    if (msg.role === 'user' && current.length > 0) {
      segments.push(current)
      current = []
    }
    current.push(msg)
  }
  if (current.length > 0) segments.push(current)
  return segments
}

interface CompactOptions {
  maxChars: number
  keepRecentTurns: number
}

// transformInput 语义：返回本次请求视图，绝不写回 canonical（doc/03 §3 定稿）
function compactView(messages: Message[], opts: CompactOptions): Message[] {
  const system = messages.filter((m) => m.role === 'system')
  const rest = messages.filter((m) => m.role !== 'system')
  const segments = segmentTurns(rest)
  const protectedCount = Math.min(opts.keepRecentTurns, segments.length)
  const compactable = segments.slice(0, segments.length - protectedCount)
  const recent = segments.slice(segments.length - protectedCount)

  // 策略顺序（doc/09 §2.4）：先便宜的工具结果瘦身，再整段成对删除
  const slimmed = compactable.map((segment) =>
    segment.map((msg) =>
      msg.role === 'tool'
        ? { ...msg, content: '[已省略]' }
        : msg
    )
  )
  let view = [...system, ...slimmed.flat(), ...recent.flat()]

  // 仍超预算：从最旧段开始整段删除（段内 tool_use/tool_result 同生共死）
  let dropCount = 0
  while (sizeOf(view) > opts.maxChars && dropCount < slimmed.length) {
    dropCount += 1
    view = [
      ...system,
      ...slimmed.slice(dropCount).flat(),
      ...recent.flat()
    ]
  }
  return view
}

function assert(cond: boolean, label: string): void {
  if (!cond) throw new Error(`ASSERT FAILED: ${label}`)
  console.log(`  ok - ${label}`)
}

// fixture：system + 24 个工具轮次，每个 tool_result 约 2KB
function buildHistory(turns: number): Message[] {
  const messages: Message[] = [
    { role: 'system', content: 'You are Kern, a coding agent. 规则与身份段。' }
  ]
  for (let i = 0; i < turns; i++) {
    const callId = `call_${i}`
    messages.push(
      { role: 'user', content: `第 ${i} 个任务：读文件并修改` },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: `我来处理第 ${i} 个任务。` },
          {
            type: 'tool-use',
            call: { id: callId, name: 'read', input: { path: `src/f${i}.ts` } }
          }
        ]
      },
      { role: 'tool', toolCallId: callId, content: 'x'.repeat(2048) },
      {
        role: 'assistant',
        content: [{ type: 'text', text: `第 ${i} 个任务完成。` }]
      }
    )
  }
  return messages
}

const canonical = buildHistory(24)
const canonicalSnapshot = JSON.stringify(canonical)
assertPairing(canonical)
console.log(`[1] 原始历史 ${canonical.length} 条消息 / ${sizeOf(canonical)} chars`)

console.log('[2] 瘦身路径：预算足够时只替换旧 tool_result，前缀逐字稳定')
const slimBudget = sizeOf(canonical) - 20 * 2048 + 4096
const slimView = compactView(canonical, {
  maxChars: slimBudget,
  keepRecentTurns: 2
})
assertPairing(slimView)
assert(slimView.length === canonical.length, '瘦身不改变消息数量与位置')
assert(
  JSON.stringify(slimView[0]) === JSON.stringify(canonical[0]),
  'system prompt 逐字不变'
)
const assistantUnchanged = slimView.every((msg, i) =>
  msg.role === 'assistant' || msg.role === 'user'
    ? JSON.stringify(msg) === JSON.stringify(canonical[i])
    : true
)
assert(assistantUnchanged, '全部 assistant/user 消息逐字不变（prompt cache 前缀稳定）')
assert(
  slimView.some((m) => m.role === 'tool' && m.content === '[已省略]'),
  '旧 tool_result 已替换为占位'
)
assert(
  slimView.filter((m) => m.role === 'tool' && m.content !== '[已省略]')
    .length === 2,
  '最近 2 轮 tool_result 保留全文'
)

console.log('[3] 成对删除路径：紧预算下整段删除，配对仍完整')
const tightView = compactView(canonical, {
  maxChars: 12_000,
  keepRecentTurns: 2
})
assertPairing(tightView)
assert(sizeOf(tightView) <= 12_000, '视图压到预算内')
assert(
  JSON.stringify(tightView[0]) === JSON.stringify(canonical[0]),
  'system 仍永不压缩'
)
const tightToolIds = tightView
  .filter((m): m is Extract<Message, { role: 'tool' }> => m.role === 'tool')
  .map((m) => m.toolCallId)
assert(
  tightToolIds.every((id) =>
    tightView.some(
      (m) =>
        m.role === 'assistant' &&
        m.content.some((b) => b.type === 'tool-use' && b.call.id === id)
    )
  ),
  '每个保留的 tool_result 都有配对的 tool_use'
)

console.log('[4] 视图语义：canonical 历史未被写回')
assert(JSON.stringify(canonical) === canonicalSnapshot, '压缩后 canonical 逐字不变')

console.log('[5] 反例：单删 tool_result 一侧 → 配对校验立即报错')
const naive = canonical.filter((m) => m.role !== 'tool')
let caught = false
try {
  assertPairing(naive)
} catch (err) {
  caught = err instanceof Error && err.message.includes('orphan tool_use')
}
assert(caught, '单删一侧被配对校验拦截（文档所述高频 bug 成立）')

console.log('\nDEMO 03 PASS: 06/03 的压缩硬约束（成对删除 / system 保留 / 视图语义 / 前缀稳定）可按文档实现')

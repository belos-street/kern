import { describe, expect, test } from 'bun:test'
import { fauxModel, fauxProvider, type Context, type FauxResponse } from '@kern/ai'
import { agentLoop, agentLoopContinue, runAgentLoop, runAgentLoopContinue } from './agent-loop.ts'
import type {
  AgentContext,
  AgentEvent,
  AgentLoopConfig,
  AgentMessage,
  AgentTool,
  StreamFn
} from './types.ts'

const model = fauxModel()

function user(text: string): AgentMessage {
  return { role: 'user', content: [{ type: 'text', text }], timestamp: 1 }
}

function toolCall(id: string, name = 'echo', args: Record<string, unknown> = {}): FauxResponse {
  return { content: [{ type: 'toolCall', id, name, arguments: args }] }
}

function textResponse(text: string): FauxResponse {
  return { content: [{ type: 'text', text }] }
}

function makeConfig(overrides: Partial<AgentLoopConfig> = {}): AgentLoopConfig {
  return { model, convertToLlm: (messages) => messages as never, ...overrides }
}

const echoTool: AgentTool = {
  name: 'echo',
  label: 'Echo',
  description: 'Echo',
  parameters: { type: 'object', properties: {} },
  execute: async () => ({ content: [{ type: 'text', text: 'tool-ok' }], details: undefined })
}

function createStreamFn(responses: FauxResponse[], requests?: Context[]): StreamFn {
  const provider = fauxProvider({
    responses,
    onRequest: (_model, context) => {
      requests?.push(context)
    }
  })
  return (m, context, options) => provider.stream(m, context, options)
}

async function collect(stream: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}

describe('agent-loop review fixes', () => {
  test('agentLoop closes stream and emits agent_end when streamFn throws synchronously', async () => {
    const context: AgentContext = { systemPrompt: '', messages: [], tools: [] }
    const stream = agentLoop([user('hi')], context, makeConfig(), undefined, () => {
      throw new Error('sync boom')
    })
    const events = await collect(stream)
    expect(events.some((event) => event.type === 'agent_end')).toBe(true)
    const end = events.find((event) => event.type === 'agent_end')
    expect(end?.type === 'agent_end' ? end.messages : []).toHaveLength(2)
    expect(
      end?.type === 'agent_end' ? (end.messages[1] as { stopReason?: string }).stopReason : ''
    ).toBe('error')
  })

  test('runAgentLoopContinue does not mutate caller context arrays', async () => {
    const messages = [user('hi')]
    const tools = [echoTool]
    const context: AgentContext = { systemPrompt: '', messages, tools }
    const config = makeConfig({ model, convertToLlm: (value) => value as never })
    const result = await runAgentLoopContinue(
      context,
      config,
      () => {},
      undefined,
      createStreamFn([textResponse('done')])
    )
    expect(messages).toHaveLength(1)
    expect(tools).toHaveLength(1)
    expect(result).toHaveLength(1)
    expect(result[0]?.role).toBe('assistant')
  })

  test('afterToolCall throw preserves toolResult pairing and loop continues', async () => {
    const context: AgentContext = { systemPrompt: '', messages: [], tools: [echoTool] }
    const config = makeConfig({
      afterToolCall: () => {
        throw new Error('after hook boom')
      }
    })
    const events: AgentEvent[] = []
    const result = await runAgentLoop(
      [user('run echo')],
      context,
      config,
      (event) => {
        events.push(event)
      },
      undefined,
      createStreamFn([toolCall('call_1'), textResponse('final')])
    )
    expect(result.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'toolResult',
      'assistant'
    ])
    const toolResult = result.find((message) => message.role === 'toolResult')
    expect(toolResult?.role === 'toolResult' ? toolResult.isError : true).toBe(false)
    expect(toolResult?.role === 'toolResult' ? toolResult.content[0]?.text : '').toBe('tool-ok')
    expect(events.some((event) => event.type === 'agent_end')).toBe(true)
  })
})

describe('agentLoop mid-run failure', () => {
  test('agent_end.messages keeps messages produced before a later streamFn failure', async () => {
    const context: AgentContext = { systemPrompt: '', messages: [], tools: [echoTool] }
    const baseProvider = fauxProvider({ responses: [toolCall('call_1')] })
    let calls = 0
    const streamFn: StreamFn = (m, ctx, options) => {
      calls += 1
      if (calls >= 2) throw new Error('second stream fail')
      return baseProvider.stream(m, ctx, options)
    }
    const stream = agentLoop([user('run echo')], context, makeConfig(), undefined, streamFn)
    const events = await collect(stream)
    const end = events.find((event) => event.type === 'agent_end')
    const messages = end?.type === 'agent_end' ? end.messages : []
    expect(messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'toolResult',
      'assistant'
    ])
    expect(messages[messages.length - 1]?.role).toBe('assistant')
  })
})

describe('agentLoopContinue mid-run failure', () => {
  test('agent_end.messages keeps messages produced before a later streamFn failure', async () => {
    const context: AgentContext = {
      systemPrompt: '',
      messages: [user('run echo')],
      tools: [echoTool]
    }
    const baseProvider = fauxProvider({ responses: [toolCall('call_1')] })
    let calls = 0
    const streamFn: StreamFn = (m, ctx, options) => {
      calls += 1
      if (calls >= 2) throw new Error('second stream fail')
      return baseProvider.stream(m, ctx, options)
    }
    const stream = agentLoopContinue(context, makeConfig(), undefined, streamFn)
    const events = await collect(stream)
    const end = events.find((event) => event.type === 'agent_end')
    const messages = end?.type === 'agent_end' ? end.messages : []
    expect(messages.map((message) => message.role)).toEqual([
      'assistant',
      'toolResult',
      'assistant'
    ])
    expect((messages[messages.length - 1] as { stopReason?: string }).stopReason).toBe('error')
  })
})

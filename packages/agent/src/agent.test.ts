import { describe, expect, test } from 'bun:test'
import { fauxModel, fauxProvider, type Context, type FauxResponse } from '@kern/ai'
import { Agent } from './agent.ts'
import type { AgentEvent, AgentMessage, AgentTool, StreamFn } from './types.ts'

const model = fauxModel()

function textResponse(text: string, delayMs?: number): FauxResponse {
  return { content: [{ type: 'text', text }], delayMs }
}

function toolCallResponse(id: string, name: string, args: Record<string, unknown>): FauxResponse {
  return { content: [{ type: 'toolCall', id, name, arguments: args }] }
}

function userMessage(text: string): AgentMessage {
  return { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() }
}

function createHarness(responses: FauxResponse[]) {
  const requests: Context[] = []
  const provider = fauxProvider({
    responses,
    onRequest: (_model, context) => {
      requests.push(context)
    }
  })
  const streamFn: StreamFn = (streamModel, context, options) =>
    provider.stream(streamModel, context, options)
  return { requests, streamFn }
}

describe('Agent', () => {
  test('runs a prompt, emits events and updates state', async () => {
    const { streamFn } = createHarness([textResponse('Hello')])
    const agent = new Agent({
      initialState: { systemPrompt: 'You are helpful.', model, tools: [] },
      streamFn
    })
    const events: AgentEvent[] = []
    const streamingDuringUpdate: boolean[] = []
    agent.subscribe((event) => {
      events.push(event)
      if (event.type === 'message_update') streamingDuringUpdate.push(agent.state.isStreaming)
    })

    await agent.prompt('hi')

    expect(streamingDuringUpdate.length).toBeGreaterThan(0)
    expect(streamingDuringUpdate.every(Boolean)).toBe(true)
    expect(events.map((event) => event.type)).toContain('agent_end')

    const messages = agent.state.messages
    expect(messages).toHaveLength(2)
    expect(messages[0]).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: 'hi' }]
    })
    expect(messages[1]).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: 'Hello' }],
      stopReason: 'stop'
    })
    expect(agent.state.isStreaming).toBe(false)
    expect(agent.state.streamingMessage).toBeUndefined()
    expect(agent.state.errorMessage).toBeUndefined()
  })

  test('rejects prompts while processing and injects follow-up messages afterwards', async () => {
    const { requests, streamFn } = createHarness([
      textResponse('first', 20),
      textResponse('second')
    ])
    const agent = new Agent({ initialState: { model }, streamFn })

    const run = agent.prompt('hi')
    await expect(agent.prompt('again')).rejects.toThrow('already processing')
    agent.followUp(userMessage('later'))
    await run

    expect(requests).toHaveLength(2)
    expect(agent.state.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant'
    ])
    const lastAssistant = agent.state.messages.at(-1)
    expect(lastAssistant?.role === 'assistant' ? lastAssistant.content : []).toEqual([
      { type: 'text', text: 'second' }
    ])
  })

  test('steers the current run from inside a tool execution', async () => {
    const { requests, streamFn } = createHarness([
      toolCallResponse('call_steer', 'steer_me', {}),
      textResponse('after steering')
    ])

    let agent!: Agent
    const steerTool: AgentTool = {
      name: 'steer_me',
      label: 'Steer me',
      description: 'Queues a steering message',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        agent.steer(userMessage('steered'))
        return { content: [{ type: 'text', text: 'ok' }], details: undefined }
      }
    }
    agent = new Agent({
      initialState: { systemPrompt: 'sys', model, tools: [steerTool] },
      streamFn
    })
    const events: AgentEvent[] = []
    agent.subscribe((event) => {
      events.push(event)
    })

    await agent.prompt('hi')

    expect(requests).toHaveLength(2)
    expect(requests[1]?.messages.at(-1)).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: 'steered' }]
    })
    expect(agent.state.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'toolResult',
      'user',
      'assistant'
    ])
    expect(events.some((event) => event.type === 'turn_start')).toBe(true)
  })

  test('aborts an active run and records the aborted assistant message', async () => {
    const { streamFn } = createHarness([textResponse('slow', 1000)])
    const agent = new Agent({ initialState: { model }, streamFn })

    const run = agent.prompt('hi')
    await Bun.sleep(5)
    agent.abort()
    await run

    const last = agent.state.messages.at(-1)
    expect(last?.role).toBe('assistant')
    if (last?.role === 'assistant') {
      expect(last.stopReason).toBe('aborted')
      expect(last.errorMessage).toBe('Request was aborted')
    }
    expect(agent.state.errorMessage).toBe('Request was aborted')
    expect(agent.state.isStreaming).toBe(false)
    expect(agent.state.pendingToolCalls.size).toBe(0)
  })

  test('continue() resumes from a user message tail', async () => {
    const { requests, streamFn } = createHarness([textResponse('continued')])
    const agent = new Agent({
      initialState: { systemPrompt: 'sys', model, messages: [userMessage('hello')] },
      streamFn
    })

    await agent.continue()

    expect(requests).toHaveLength(1)
    expect(requests[0]?.messages).toHaveLength(1)
    expect(agent.state.messages.map((message) => message.role)).toEqual(['user', 'assistant'])
    const last = agent.state.messages.at(-1)
    expect(last?.role === 'assistant' ? last.content : []).toEqual([
      { type: 'text', text: 'continued' }
    ])
  })

  test('continue() consumes queued steering when the tail is an assistant message', async () => {
    const { requests, streamFn } = createHarness([textResponse('one'), textResponse('two')])
    const agent = new Agent({ initialState: { systemPrompt: 'sys', model }, streamFn })

    await agent.prompt('hi')
    agent.steer(userMessage('steer'))
    await agent.continue()

    expect(requests).toHaveLength(2)
    expect(agent.state.messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant'
    ])
  })

  test('continue() rejects when there is nothing to continue from', async () => {
    const { streamFn } = createHarness([])
    const empty = new Agent({ initialState: { model }, streamFn })
    await expect(empty.continue()).rejects.toThrow('No messages to continue from')

    const { streamFn: secondStreamFn } = createHarness([textResponse('one')])
    const agent = new Agent({ initialState: { model }, streamFn: secondStreamFn })
    await agent.prompt('hi')
    await expect(agent.continue()).rejects.toThrow('Cannot continue from message role: assistant')
  })

  test('reset() clears messages, queues and runtime flags but keeps configuration', async () => {
    const { streamFn } = createHarness([textResponse('one')])
    const agent = new Agent({
      initialState: { systemPrompt: 'sys', model, tools: [createNoopTool()] },
      streamFn
    })
    await agent.prompt('hi')
    agent.followUp(userMessage('queued'))
    expect(agent.hasQueuedMessages()).toBe(true)
    expect(agent.peekQueuedMessages()).toHaveLength(1)

    agent.reset()

    expect(agent.state.messages).toEqual([])
    expect(agent.hasQueuedMessages()).toBe(false)
    expect(agent.state.isStreaming).toBe(false)
    expect(agent.state.errorMessage).toBeUndefined()
    expect(agent.state.systemPrompt).toBe('sys')
    expect(agent.state.tools).toHaveLength(1)
  })

  test('waitForIdle() resolves after awaited agent_end listeners settle', async () => {
    const { streamFn } = createHarness([textResponse('done')])
    const agent = new Agent({ initialState: { model }, streamFn })
    let settled = false
    agent.subscribe(async (event) => {
      if (event.type === 'agent_end') {
        await Bun.sleep(10)
        settled = true
      }
    })

    const run = agent.prompt('hi')
    await agent.waitForIdle()

    expect(settled).toBe(true)
    expect(agent.state.isStreaming).toBe(false)
    await run
  })

  test('turns thrown stream errors into a failure assistant message', async () => {
    const agent = new Agent({
      initialState: { systemPrompt: 'sys', model },
      streamFn: () => {
        throw new Error('network down')
      }
    })
    const events: AgentEvent[] = []
    agent.subscribe((event) => {
      events.push(event)
    })

    await agent.prompt('hi')

    const last = agent.state.messages.at(-1)
    expect(last?.role).toBe('assistant')
    if (last?.role === 'assistant') {
      expect(last.stopReason).toBe('error')
      expect(last.errorMessage).toBe('network down')
    }
    expect(agent.state.errorMessage).toBe('network down')
    expect(agent.state.isStreaming).toBe(false)
    expect(events.at(-1)?.type).toBe('agent_end')
    expect(agent.state.messages.map((message) => message.role)).toEqual(['user', 'assistant'])
  })
})

function createNoopTool(): AgentTool {
  return {
    name: 'noop',
    label: 'Noop',
    description: 'Does nothing',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: '' }], details: undefined })
  }
}

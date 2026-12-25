import { describe, expect, test } from 'bun:test'
import { fauxModel, fauxProvider, type Context, type FauxResponse, type Message } from '@kern/ai'
import { runAgentLoop } from './agent-loop.ts'
import type {
  AgentContext,
  AgentEvent,
  AgentLoopConfig,
  AgentMessage,
  AgentTool,
  StreamFn
} from './types.ts'

const model = fauxModel()

function textResponse(text: string): FauxResponse {
  return { content: [{ type: 'text', text }] }
}

function toolCallResponse(
  calls: Array<{ id: string; name: string; args: Record<string, unknown> }>,
  stopReason?: FauxResponse['stopReason']
): FauxResponse {
  return {
    content: calls.map((call) => ({
      type: 'toolCall' as const,
      id: call.id,
      name: call.name,
      arguments: call.args
    })),
    stopReason
  }
}

function userMessage(text: string): AgentMessage {
  return { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() }
}

function createContext(overrides: Partial<AgentContext> = {}): AgentContext {
  return { systemPrompt: 'system prompt', messages: [], tools: [], ...overrides }
}

function createLoopHarness(responses: FauxResponse[]) {
  const events: AgentEvent[] = []
  const requests: Context[] = []
  const provider = fauxProvider({
    responses,
    onRequest: (_model, context) => {
      requests.push(context)
    }
  })
  const streamFn: StreamFn = (streamModel, context, options) =>
    provider.stream(streamModel, context, options)
  const emit = async (event: AgentEvent): Promise<void> => {
    events.push(event)
  }
  const createConfig = (overrides: Partial<AgentLoopConfig> = {}): AgentLoopConfig => ({
    model,
    convertToLlm: (messages) => messages,
    ...overrides
  })
  return { events, requests, streamFn, emit, createConfig }
}

type EchoParams = { value?: string; delay?: number }

function createEchoTool(executeOverride?: AgentTool<EchoParams>['execute']): AgentTool {
  const defaultExecute: AgentTool<EchoParams>['execute'] = async (_id, params) => {
    const value = String(params.value)
    const delay = typeof params.delay === 'number' ? params.delay : 0
    if (delay > 0) await Bun.sleep(delay)
    return { content: [{ type: 'text', text: `echo:${value}` }], details: { value } }
  }
  return {
    name: 'echo',
    label: 'Echo',
    description: 'Echo a value after an optional delay',
    parameters: {
      type: 'object',
      properties: { value: { type: 'string' }, delay: { type: 'integer' } },
      required: ['value']
    },
    execute: executeOverride ?? defaultExecute
  }
}

describe('runAgentLoop', () => {
  test('streams a simple text turn and emits the expected event sequence', async () => {
    const { events, requests, streamFn, emit, createConfig } = createLoopHarness([
      textResponse('Hello')
    ])
    const prompt = userMessage('hi')

    const messages = await runAgentLoop(
      [prompt],
      createContext(),
      createConfig(),
      emit,
      undefined,
      streamFn
    )

    expect(events.map((event) => event.type)).toEqual([
      'agent_start',
      'turn_start',
      'message_start',
      'message_end',
      'message_start',
      'message_update',
      'message_update',
      'message_update',
      'message_update',
      'message_end',
      'turn_end',
      'agent_end'
    ])
    expect(messages).toHaveLength(2)
    expect(messages[0]).toEqual(prompt)
    const assistant = messages[1]!
    expect(assistant.role).toBe('assistant')
    if (assistant.role === 'assistant') {
      expect(assistant.content).toEqual([{ type: 'text', text: 'Hello' }])
      expect(assistant.stopReason).toBe('stop')
    }

    expect(requests).toHaveLength(1)
    expect(requests[0]?.systemPrompt).toBe('system prompt')
    expect(requests[0]?.messages).toEqual([prompt])

    const end = events.at(-1)
    expect(end?.type === 'agent_end' ? end.messages : []).toEqual(messages)
  })

  test('executes parallel tool calls and keeps result order in the transcript', async () => {
    const { events, requests, streamFn, emit, createConfig } = createLoopHarness([
      toolCallResponse([
        { id: 'call_a', name: 'echo', args: { value: 'A', delay: 30 } },
        { id: 'call_b', name: 'echo', args: { value: 'B', delay: 1 } }
      ]),
      textResponse('final')
    ])
    const tool = createEchoTool()

    const messages = await runAgentLoop(
      [userMessage('go')],
      createContext({ tools: [tool] }),
      createConfig(),
      emit,
      undefined,
      streamFn
    )

    const startedIds = events
      .filter((event) => event.type === 'tool_execution_start')
      .map((event) => event.toolCallId)
    const endedIds = events
      .filter((event) => event.type === 'tool_execution_end')
      .map((event) => event.toolCallId)
    expect(startedIds).toEqual(['call_a', 'call_b'])
    expect(endedIds).toEqual(['call_b', 'call_a'])

    const toolResults = messages.filter((message) => message.role === 'toolResult')
    expect(toolResults.map((message) => message.toolCallId)).toEqual(['call_a', 'call_b'])
    expect(toolResults[0]?.content).toEqual([{ type: 'text', text: 'echo:A' }])
    expect(toolResults[1]?.content).toEqual([{ type: 'text', text: 'echo:B' }])

    expect(requests).toHaveLength(2)
    expect(requests[1]?.messages.map((message: Message) => message.role)).toEqual([
      'user',
      'assistant',
      'toolResult',
      'toolResult'
    ])

    const turnStarts = events.filter((event) => event.type === 'turn_start')
    expect(turnStarts).toHaveLength(2)
    const last = messages.at(-1)
    expect(last?.role).toBe('assistant')
    if (last?.role === 'assistant') {
      expect(last.content).toEqual([{ type: 'text', text: 'final' }])
    }
  })

  test('runs tool calls sequentially when toolExecution is sequential', async () => {
    const { events, streamFn, emit, createConfig } = createLoopHarness([
      toolCallResponse([
        { id: 'call_a', name: 'echo', args: { value: 'A', delay: 20 } },
        { id: 'call_b', name: 'echo', args: { value: 'B', delay: 1 } }
      ]),
      textResponse('done')
    ])

    await runAgentLoop(
      [userMessage('go')],
      createContext({ tools: [createEchoTool()] }),
      createConfig({ toolExecution: 'sequential' }),
      emit,
      undefined,
      streamFn
    )

    const endedIds = events
      .filter((event) => event.type === 'tool_execution_end')
      .map((event) => event.toolCallId)
    expect(endedIds).toEqual(['call_a', 'call_b'])
  })

  test('forces sequential execution when any tool in the batch is sequential', async () => {
    const { events, streamFn, emit, createConfig } = createLoopHarness([
      toolCallResponse([
        { id: 'call_a', name: 'echo', args: { value: 'A' } },
        { id: 'call_b', name: 'locked', args: { value: 'B' } }
      ]),
      textResponse('done')
    ])
    const lockedTool: AgentTool = {
      ...createEchoTool(),
      name: 'locked',
      executionMode: 'sequential'
    }

    await runAgentLoop(
      [userMessage('go')],
      createContext({ tools: [createEchoTool(), lockedTool] }),
      createConfig(),
      emit,
      undefined,
      streamFn
    )

    const eventsInOrder = events
      .filter(
        (event) => event.type === 'tool_execution_start' || event.type === 'tool_execution_end'
      )
      .map((event) =>
        event.type === 'tool_execution_start'
          ? `start:${event.toolCallId}`
          : `end:${event.toolCallId}`
      )
    expect(eventsInOrder).toEqual(['start:call_a', 'end:call_a', 'start:call_b', 'end:call_b'])
  })

  test('applies beforeToolCall, afterToolCall and reports validation / lookup errors', async () => {
    const { streamFn, emit, createConfig } = createLoopHarness([
      toolCallResponse([
        { id: 'call_ok', name: 'echo', args: { value: 'A' } },
        { id: 'call_block', name: 'echo', args: { value: 'B' } },
        { id: 'call_bad', name: 'echo', args: { value: 42 } },
        { id: 'call_unknown', name: 'nope', args: {} }
      ]),
      textResponse('recovered')
    ])

    let executed = 0
    const tool = createEchoTool(async (_id, params) => {
      executed += 1
      return { content: [{ type: 'text', text: `echo:${String(params.value)}` }], details: {} }
    })
    const blockedIds: string[] = []

    const messages = await runAgentLoop(
      [userMessage('go')],
      createContext({ tools: [tool] }),
      createConfig({
        beforeToolCall: async ({ toolCall }) => {
          if (toolCall.id === 'call_block') {
            blockedIds.push(toolCall.id)
            return { block: true, reason: 'not allowed' }
          }
          return undefined
        },
        afterToolCall: async ({ result }) => {
          return {
            content: [{ type: 'text', text: `overridden:${result.content[0]?.text ?? ''}` }]
          }
        }
      }),
      emit,
      undefined,
      streamFn
    )

    const toolResults = messages.filter((message) => message.role === 'toolResult')
    expect(toolResults).toHaveLength(4)
    expect(executed).toBe(1)
    expect(blockedIds).toEqual(['call_block'])

    expect(toolResults[0]).toMatchObject({
      toolCallId: 'call_ok',
      isError: false,
      content: [{ type: 'text', text: 'overridden:echo:A' }]
    })
    expect(toolResults[1]).toMatchObject({
      toolCallId: 'call_block',
      isError: true,
      content: [{ type: 'text', text: 'not allowed' }]
    })
    expect(toolResults[2]?.isError).toBe(true)
    expect(toolResults[2]?.content[0]?.text).toContain('Validation failed for tool "echo"')
    expect(toolResults[3]?.isError).toBe(true)
    expect(toolResults[3]?.content[0]?.text).toBe('Tool nope not found')
  })

  test('stops after the tool batch when every result sets terminate', async () => {
    const { events, requests, streamFn, emit, createConfig } = createLoopHarness([
      toolCallResponse([{ id: 'call_1', name: 'stop', args: {} }]),
      textResponse('unreachable')
    ])
    const stopTool: AgentTool = {
      name: 'stop',
      label: 'Stop',
      description: 'Finish the run',
      parameters: { type: 'object', properties: {} },
      execute: async () => ({
        content: [{ type: 'text', text: 'stopped' }],
        details: undefined,
        terminate: true
      })
    }

    const messages = await runAgentLoop(
      [userMessage('go')],
      createContext({ tools: [stopTool] }),
      createConfig(),
      emit,
      undefined,
      streamFn
    )

    expect(requests).toHaveLength(1)
    expect(
      messages.some(
        (message) =>
          message.role === 'assistant' &&
          message.stopReason === 'stop' &&
          message.content.some((block) => block.type === 'text' && block.text === 'unreachable')
      )
    ).toBe(false)
    expect(events.filter((event) => event.type === 'turn_start')).toHaveLength(1)
    expect(events.at(-1)?.type).toBe('agent_end')
  })

  test('fails all tool calls when the response was truncated by token limit', async () => {
    const { requests, streamFn, emit, createConfig } = createLoopHarness([
      toolCallResponse([{ id: 'call_1', name: 'echo', args: { value: 'A' } }], 'length'),
      textResponse('retried')
    ])

    let executed = 0
    const tool = createEchoTool(async () => {
      executed += 1
      return { content: [{ type: 'text', text: 'should not run' }], details: undefined }
    })

    const messages = await runAgentLoop(
      [userMessage('go')],
      createContext({ tools: [tool] }),
      createConfig(),
      emit,
      undefined,
      streamFn
    )

    expect(executed).toBe(0)
    expect(requests).toHaveLength(2)
    const toolResult = messages.find((message) => message.role === 'toolResult')
    expect(toolResult?.isError).toBe(true)
    expect(toolResult?.content[0]?.text).toContain('output token limit')
  })

  test('applies transformContext, convertToLlm and getApiKey before the request', async () => {
    const requests: Context[] = []
    const seenApiKeys: Array<string | undefined> = []
    const provider = fauxProvider({
      responses: [textResponse('ok')],
      onRequest: (_model, context) => {
        requests.push(context)
      }
    })
    const streamFn: StreamFn = (streamModel, context, options) => {
      seenApiKeys.push(options?.apiKey)
      return provider.stream(streamModel, context, options)
    }
    const emit = async (): Promise<void> => {}
    const oldMessages: AgentMessage[] = [userMessage('old'), userMessage('recent')]
    const prompt = userMessage('new')
    let convertedCount = 0

    await runAgentLoop(
      [prompt],
      createContext({ messages: oldMessages }),
      {
        model,
        transformContext: async (messages) => messages.slice(-1),
        convertToLlm: (messages) => {
          convertedCount = messages.length
          return messages
        },
        getApiKey: () => 'secret-key'
      },
      emit,
      undefined,
      streamFn
    )

    expect(convertedCount).toBe(1)
    expect(requests[0]?.messages).toEqual([prompt])
    expect(seenApiKeys).toEqual(['secret-key'])
  })

  test('emits tool_execution_update events before tool_execution_end', async () => {
    const { events, streamFn, emit, createConfig } = createLoopHarness([
      toolCallResponse([{ id: 'call_1', name: 'streamer', args: {} }]),
      textResponse('done')
    ])
    const streamingTool: AgentTool = {
      name: 'streamer',
      label: 'Streamer',
      description: 'Streams progress updates',
      parameters: { type: 'object', properties: {} },
      execute: async (_id, _params, _signal, onUpdate) => {
        onUpdate?.({ content: [{ type: 'text', text: 'half' }], details: undefined })
        return { content: [{ type: 'text', text: 'all' }], details: undefined }
      }
    }

    await runAgentLoop(
      [userMessage('go')],
      createContext({ tools: [streamingTool] }),
      createConfig(),
      emit,
      undefined,
      streamFn
    )

    const relevant = events
      .filter(
        (event) =>
          event.type === 'tool_execution_start' ||
          event.type === 'tool_execution_update' ||
          event.type === 'tool_execution_end'
      )
      .map((event) => event.type)
    expect(relevant).toEqual([
      'tool_execution_start',
      'tool_execution_update',
      'tool_execution_end'
    ])
    const update = events.find((event) => event.type === 'tool_execution_update')
    expect(update?.type === 'tool_execution_update' ? update.partialResult.content : []).toEqual([
      { type: 'text', text: 'half' }
    ])
  })

  test('ends the loop with error events when the model stream fails', async () => {
    const { events, streamFn, emit, createConfig } = createLoopHarness([
      { stopReason: 'error', errorMessage: 'boom' }
    ])

    const messages = await runAgentLoop(
      [userMessage('hi')],
      createContext(),
      createConfig(),
      emit,
      undefined,
      streamFn
    )

    const last = messages.at(-1)
    expect(last?.role).toBe('assistant')
    if (last?.role === 'assistant') {
      expect(last.stopReason).toBe('error')
      expect(last.errorMessage).toBe('boom')
    }
    expect(events.map((event) => event.type).slice(-2)).toEqual(['turn_end', 'agent_end'])
    const turnEnd = events.find((event) => event.type === 'turn_end')
    expect(turnEnd?.type === 'turn_end' ? turnEnd.toolResults : []).toEqual([])
  })

  test('aborts an in-flight model response', async () => {
    const { events, streamFn, emit, createConfig } = createLoopHarness([
      { content: [{ type: 'text', text: 'slow' }], delayMs: 500 }
    ])
    const controller = new AbortController()
    const run = runAgentLoop(
      [userMessage('hi')],
      createContext(),
      createConfig(),
      emit,
      controller.signal,
      streamFn
    )
    setTimeout(() => controller.abort(), 5)
    const messages = await run

    const last = messages.at(-1)
    expect(last?.role).toBe('assistant')
    if (last?.role === 'assistant') {
      expect(last.stopReason).toBe('aborted')
      expect(last.errorMessage).toBe('Request was aborted')
    }
    const abortedMessageEnd = events.find(
      (event) =>
        event.type === 'message_end' &&
        event.message.role === 'assistant' &&
        event.message.stopReason === 'aborted'
    )
    expect(abortedMessageEnd).toBeDefined()
    expect(events.at(-1)?.type).toBe('agent_end')
  })

  test('injects steering messages after the current turn', async () => {
    const steeringMessage = userMessage('steer')
    let steeringPolls = 0
    const { requests, streamFn, emit, createConfig } = createLoopHarness([
      toolCallResponse([{ id: 'call_1', name: 'echo', args: { value: 'A' } }]),
      textResponse('after steering')
    ])

    const messages = await runAgentLoop(
      [userMessage('go')],
      createContext({ tools: [createEchoTool()] }),
      createConfig({
        getSteeringMessages: async () => {
          steeringPolls += 1
          return steeringPolls === 2 ? [steeringMessage] : []
        }
      }),
      emit,
      undefined,
      streamFn
    )

    expect(requests).toHaveLength(2)
    expect(requests[1]?.messages.at(-1)).toEqual(steeringMessage)
    expect(messages.some((message) => message === steeringMessage)).toBe(true)
  })

  test('runs follow-up messages after the agent would otherwise stop', async () => {
    const followUp = userMessage('follow up')
    let followUpPolls = 0
    const { events, requests, streamFn, emit, createConfig } = createLoopHarness([
      textResponse('first'),
      textResponse('second')
    ])

    const messages = await runAgentLoop(
      [userMessage('go')],
      createContext(),
      createConfig({
        getFollowUpMessages: async () => {
          followUpPolls += 1
          return followUpPolls === 1 ? [followUp] : []
        }
      }),
      emit,
      undefined,
      streamFn
    )

    expect(requests).toHaveLength(2)
    expect(requests[1]?.messages.at(-1)).toEqual(followUp)
    expect(events.filter((event) => event.type === 'turn_start')).toHaveLength(2)
    expect(messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant'
    ])
  })
})

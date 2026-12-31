import { describe, expect, test } from 'bun:test'
import { resolve } from 'node:path'
import type { AgentTool } from '@kern/agent'
import { loadExtensionRunner } from './loader.ts'
import { ExtensionRunner } from './runner.ts'

function fakeTool(name: string): AgentTool {
  return {
    name,
    label: name,
    description: `Fake ${name}`,
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: undefined })
  }
}

describe('ExtensionRunner hooks', () => {
  test('aggregates after_tool_call overrides in order and tolerates throwing handlers', async () => {
    const runner = new ExtensionRunner()
    await runner.load([
      {
        name: 'hooks',
        factory(api) {
          api.on('after_tool_call', (input) => {
            if (input.toolName === 'edit') {
              return { content: [{ type: 'text', text: 'first' }], isError: false }
            }
            return undefined
          })
          api.on('after_tool_call', () => {
            throw new Error('boom')
          })
          api.on('after_tool_call', (input) => ({
            content: [{ type: 'text', text: `${input.result.content[0]?.text ?? ''}-second` }],
            details: { ok: true },
            terminate: true
          }))
        }
      }
    ])
    expect(runner.hasAfterToolHandlers()).toBe(true)
    const override = await runner.runAfterToolCall({
      toolCallId: 'c1',
      toolName: 'edit',
      args: {},
      result: { content: [{ type: 'text', text: 'base' }], details: undefined },
      isError: false
    })
    expect(override).toEqual({
      content: [{ type: 'text', text: 'first-second' }],
      details: { ok: true },
      isError: false,
      terminate: true
    })
  })

  test('context handlers chain with copies and skip throwing handlers', async () => {
    const runner = new ExtensionRunner()
    await runner.load([
      {
        name: 'ctx',
        factory(api) {
          api.on('context', (messages) => {
            messages.push({
              role: 'user',
              content: [{ type: 'text', text: 'injected' }],
              timestamp: 1
            })
            return messages
          })
          api.on('context', () => {
            throw new Error('bad context handler')
          })
          api.on('context', (messages) => messages.filter((message) => message.role !== 'system'))
        }
      }
    ])
    expect(runner.hasContextHandlers()).toBe(true)
    const original = [
      { role: 'system' as const, content: 'sys', timestamp: 1 },
      { role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }], timestamp: 2 }
    ]
    const result = await runner.runContext(original)
    expect(result).toHaveLength(2)
    expect(result.every((message) => message.role !== 'system')).toBe(true)
    expect(result.some((message) => message.role === 'user')).toBe(true)
    expect(original).toHaveLength(2)
  })

  test('emits lifecycle events, collects appended prompt, appendEntry and confirm', async () => {
    const entries: Array<{ type: string; data: unknown }> = []
    const runner = new ExtensionRunner({
      cwd: '/tmp/work',
      onAppendEntry: (type, data) => entries.push({ type, data }),
      confirm: (title) => title === 'allow'
    })
    const seen: string[] = []
    await runner.load([
      {
        name: 'life',
        factory(api) {
          expect(api.cwd).toBe('/tmp/work')
          api.appendSystemPrompt('extra rule')
          api.on('session_start', (event) => {
            seen.push(`start:${event.sessionId}`)
          })
          api.on('turn_end', () => {
            seen.push('turn')
          })
          api.on('agent_end', () => {
            seen.push('end')
          })
        }
      }
    ])
    expect(runner.getAppendedSystemPrompt()).toEqual(['extra rule'])
    await runner.emitSessionStart({ sessionId: 's1' })
    await runner.emitTurnEnd({
      message: { role: 'user', content: [{ type: 'text', text: 'x' }], timestamp: 1 },
      toolResults: []
    })
    await runner.emitAgentEnd({ messages: [] })
    expect(seen).toEqual(['start:s1', 'turn', 'end'])

    const apiRunner = new ExtensionRunner({
      onAppendEntry: (type, data) => entries.push({ type, data }),
      confirm: (title) => title === 'allow'
    })
    await apiRunner.load([
      {
        name: 'actions',
        async factory(api) {
          api.appendEntry('note', { ok: true })
          expect(await api.confirm('allow', 'detail')).toBe(true)
          expect(await api.confirm('deny', 'detail')).toBe(false)
        }
      }
    ])
    expect(entries).toEqual([{ type: 'note', data: { ok: true } }])

    const noConfirm = new ExtensionRunner()
    await noConfirm.load([
      {
        name: 'fallback',
        async factory(api) {
          expect(await api.confirm('nope')).toBe(false)
        }
      }
    ])
  })

  test('rejects duplicate extension tool names', async () => {
    const runner = new ExtensionRunner()
    await expect(
      runner.load([
        {
          name: 'dup',
          factory(api) {
            api.registerTool(fakeTool('same'))
            api.registerTool(fakeTool('same'))
          }
        }
      ])
    ).rejects.toThrow('重复的扩展工具名称: same')
  })

  test('loads protect-env example and blocks .env access', async () => {
    const examplePath = resolve(import.meta.dir, '../../../../examples/extensions/protect-env.ts')
    const runner = await loadExtensionRunner([examplePath], { cwd: '/repo' })
    const blockedWrite = await runner.runBeforeToolCall({
      toolCallId: 'c1',
      toolName: 'write',
      args: { path: '.env', content: 'x' }
    })
    expect(blockedWrite?.block).toBe(true)
    const blockedEdit = await runner.runBeforeToolCall({
      toolCallId: 'c2',
      toolName: 'edit',
      args: { path: '/repo/.env.local', oldText: 'a', newText: 'b' }
    })
    expect(blockedEdit?.block).toBe(true)
    const allowedExample = await runner.runBeforeToolCall({
      toolCallId: 'c3',
      toolName: 'write',
      args: { path: '.env.example', content: 'x' }
    })
    expect(allowedExample).toBeUndefined()
    const allowedSource = await runner.runBeforeToolCall({
      toolCallId: 'c4',
      toolName: 'edit',
      args: { path: 'src/app.ts', oldText: 'a', newText: 'b' }
    })
    expect(allowedSource).toBeUndefined()
    const blockedBash = await runner.runBeforeToolCall({
      toolCallId: 'c5',
      toolName: 'bash',
      args: { command: 'cat .env' }
    })
    expect(blockedBash?.block).toBe(true)
    const allowedBash = await runner.runBeforeToolCall({
      toolCallId: 'c6',
      toolName: 'bash',
      args: { command: 'cat .env.example' }
    })
    expect(allowedBash).toBeUndefined()
    const blockedMulti = await runner.runBeforeToolCall({
      toolCallId: 'c7',
      toolName: 'write',
      args: { path: '.env.production.local', content: 'x' }
    })
    expect(blockedMulti?.block).toBe(true)
    const allowedFooEnv = await runner.runBeforeToolCall({
      toolCallId: 'c8',
      toolName: 'bash',
      args: { command: 'cat foo.env' }
    })
    expect(allowedFooEnv).toBeUndefined()
    const blockedBashMulti = await runner.runBeforeToolCall({
      toolCallId: 'c9',
      toolName: 'bash',
      args: { command: 'cat .env.production.local' }
    })
    expect(blockedBashMulti?.block).toBe(true)
  })
})

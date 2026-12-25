import { describe, expect, test } from 'bun:test'
import type { AgentTool } from '@kern/agent'
import { ExtensionRunner, type ExtensionInput } from './runner.ts'

function fakeTool(name: string): AgentTool {
  return {
    name,
    label: name,
    description: `Fake ${name}`,
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: 'ok' }], details: undefined })
  }
}

const INPUT = { toolCallId: 't1', toolName: 'bash', args: { command: 'ls' } }

describe('ExtensionRunner', () => {
  test('loads extensions in order and aggregates tools with metadata', async () => {
    const runner = new ExtensionRunner()
    const inputs: ExtensionInput[] = [
      {
        name: 'alpha',
        source: '/ext/alpha.ts',
        factory(api) {
          api.registerTool(fakeTool('tool_a1'))
          api.registerTool(fakeTool('tool_a2'))
        }
      },
      {
        name: 'beta',
        factory(api) {
          api.registerTool(fakeTool('tool_b1'))
        }
      }
    ]
    await runner.load(inputs)

    expect(runner.getTools().map((t) => t.name)).toEqual(['tool_a1', 'tool_a2', 'tool_b1'])
    expect(runner.getLoadedExtensions()).toEqual([
      { name: 'alpha', source: '/ext/alpha.ts', toolNames: ['tool_a1', 'tool_a2'] },
      { name: 'beta', source: 'inline', toolNames: ['tool_b1'] }
    ])
  })

  test('before tool handlers short-circuit on first block in registration order', async () => {
    const calls: string[] = []
    const runner = new ExtensionRunner()
    await runner.load([
      {
        name: 'first',
        factory(api) {
          api.onBeforeToolCall((input) => {
            calls.push(`h1:${input.toolName}`)
            return { block: false }
          })
          api.onBeforeToolCall(() => {
            calls.push('h2')
            return { block: true, reason: '危险命令已拦截' }
          })
        }
      },
      {
        name: 'second',
        factory(api) {
          api.onBeforeToolCall(() => {
            calls.push('h3-never-called')
            return { block: true }
          })
        }
      }
    ])

    const result = await runner.runBeforeToolCall(INPUT)
    expect(result).toEqual({ block: true, reason: '危险命令已拦截' })
    expect(calls).toEqual(['h1:bash', 'h2'])
  })

  test('non-blocking handlers resolve undefined and optional terminate is passed through', async () => {
    const plain = new ExtensionRunner()
    await plain.load([
      {
        name: 'allow',
        factory(api) {
          api.onBeforeToolCall(() => undefined)
        }
      }
    ])
    expect(await plain.runBeforeToolCall(INPUT)).toBeUndefined()

    const terminating = new ExtensionRunner()
    await terminating.load([
      {
        name: 'stop',
        factory(api) {
          api.onBeforeToolCall(() => ({ block: true, terminate: true }))
        }
      }
    ])
    expect(await terminating.runBeforeToolCall(INPUT)).toEqual({
      block: true,
      reason: '被扩展拦截',
      terminate: true
    })
  })

  test('setStatus sets, overwrites, deletes and notifies onChange; statuses are sorted by key', async () => {
    let changes = 0
    const runner = new ExtensionRunner({
      onChange: () => {
        changes += 1
      }
    })
    await runner.load([
      {
        name: 'status-ext',
        factory(api) {
          api.setStatus('zeta', 'z')
          api.setStatus('alpha', 'a')
          api.setStatus('alpha', 'a2')
          api.setStatus('zeta', undefined)
        }
      }
    ])

    expect(runner.getStatuses()).toEqual([{ key: 'alpha', text: 'a2' }])
    expect(changes).toBe(4)
  })
})

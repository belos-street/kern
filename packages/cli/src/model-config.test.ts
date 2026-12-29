import { describe, expect, test } from 'bun:test'
import {
  detectLocalModelContextWindow,
  parseLmStudioContextWindow,
  parseReasoningEffort,
  parseReasoningEffortEnv,
  resolveConnectionConfig,
  resolveKnownModelContextWindow
} from './model-config.ts'

const MODELS_PAYLOAD = {
  data: [
    {
      id: 'qwen/qwen4-35b-a3b',
      object: 'model',
      state: 'loaded',
      max_context_length: 1048576,
      loaded_context_length: 498779
    },
    {
      id: 'meta/other',
      object: 'model',
      state: 'not-loaded',
      max_context_length: 262144
    }
  ]
}

describe('parseLmStudioContextWindow', () => {
  test('prefers loaded_context_length for the matching model', () => {
    expect(parseLmStudioContextWindow(MODELS_PAYLOAD, 'qwen/qwen4-35b-a3b')).toBe(498779)
  })

  test('falls back to max_context_length when loaded context is absent or invalid', () => {
    const payload = {
      data: [
        { id: 'm1', max_context_length: 1048576 },
        { id: 'm2', loaded_context_length: 0, max_context_length: 262144 },
        { id: 'm3', loaded_context_length: -1, max_context_length: 131072 },
        { id: 'm4', loaded_context_length: Number.NaN, max_context_length: 65536 }
      ]
    }
    expect(parseLmStudioContextWindow(payload, 'm1')).toBe(1048576)
    expect(parseLmStudioContextWindow(payload, 'm2')).toBe(262144)
    expect(parseLmStudioContextWindow(payload, 'm3')).toBe(131072)
    expect(parseLmStudioContextWindow(payload, 'm4')).toBe(65536)
  })

  test('returns undefined for unknown model or malformed payloads', () => {
    expect(parseLmStudioContextWindow(MODELS_PAYLOAD, 'missing/model')).toBeUndefined()
    expect(parseLmStudioContextWindow(null, 'qwen/qwen4-35b-a3b')).toBeUndefined()
    expect(parseLmStudioContextWindow({}, 'qwen/qwen4-35b-a3b')).toBeUndefined()
    expect(parseLmStudioContextWindow({ data: 'nope' }, 'qwen/qwen4-35b-a3b')).toBeUndefined()
    expect(
      parseLmStudioContextWindow({ data: [{ id: 'm', loaded_context_length: '123' }] }, 'm')
    ).toBeUndefined()
  })

  test('ignores non-object entries and non-finite values', () => {
    const payload = {
      data: [null, 'x', 42, { id: 'm', loaded_context_length: Infinity, max_context_length: 0 }]
    }
    expect(parseLmStudioContextWindow(payload, 'm')).toBeUndefined()
  })
})

describe('resolveConnectionConfig', () => {
  test('uses OpenAI defaults when non-local and env is empty', () => {
    expect(resolveConnectionConfig({ local: false, noApiKey: false }, {})).toEqual({
      modelId: 'gpt-4o-mini',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: ''
    })
  })

  test('applies non-local env and CLI override precedence', () => {
    const env = {
      KERN_MODEL: 'kern-model',
      DEFAULT_MODEL: 'default-model',
      KERN_BASE_URL: 'https://kern.test/v1',
      OPENAI_BASE_URL: 'https://openai.test/v1',
      KERN_API_KEY: 'kern-key',
      OPENAI_API_KEY: 'openai-key'
    }
    expect(resolveConnectionConfig({ local: false, noApiKey: false }, env)).toEqual({
      modelId: 'kern-model',
      baseUrl: 'https://kern.test/v1',
      apiKey: 'kern-key'
    })
    expect(
      resolveConnectionConfig(
        {
          local: false,
          model: 'cli-model',
          baseUrl: 'https://cli.test/v1',
          apiKey: 'cli-key',
          noApiKey: false
        },
        env
      )
    ).toEqual({
      modelId: 'cli-model',
      baseUrl: 'https://cli.test/v1',
      apiKey: 'cli-key'
    })
    expect(resolveConnectionConfig({ local: false, noApiKey: true }, env).apiKey).toBe('')
    expect(
      resolveConnectionConfig(
        { local: false, noApiKey: false },
        { OPENCODE_API_KEY: 'opencode-key', OPENAI_API_KEY: 'openai-key' }
      ).apiKey
    ).toBe('opencode-key')
  })

  test('local mode ignores cloud env and uses local defaults', () => {
    const env = {
      DEFAULT_MODEL: 'deepseek-flash',
      OPENAI_BASE_URL: 'https://api.deepseek.com',
      OPENAI_API_KEY: 'cloud-key',
      OPENCODE_API_KEY: 'opencode-key'
    }
    expect(resolveConnectionConfig({ local: true, noApiKey: false }, env)).toEqual({
      modelId: 'qwen/qwen4-35b-a3b',
      baseUrl: 'http://127.0.0.1:1234/v1',
      apiKey: ''
    })
  })

  test('local mode reads LOCAL_* and KERN_API_KEY, with CLI flags taking precedence', () => {
    const env = {
      LOCAL_MODEL: 'local/model',
      LOCAL_BASE_URL: 'http://localhost:8080/v1',
      KERN_API_KEY: 'local-key',
      OPENAI_API_KEY: 'cloud-key'
    }
    expect(resolveConnectionConfig({ local: true, noApiKey: false }, env)).toEqual({
      modelId: 'local/model',
      baseUrl: 'http://localhost:8080/v1',
      apiKey: 'local-key'
    })
    expect(
      resolveConnectionConfig(
        {
          local: true,
          model: 'explicit/model',
          baseUrl: 'http://127.0.0.1:9999/v1',
          apiKey: 'explicit-key',
          noApiKey: false
        },
        env
      )
    ).toEqual({
      modelId: 'explicit/model',
      baseUrl: 'http://127.0.0.1:9999/v1',
      apiKey: 'explicit-key'
    })
    expect(
      resolveConnectionConfig({ local: true, apiKey: 'explicit-key', noApiKey: true }, env).apiKey
    ).toBe('')
  })
})

describe('parseReasoningEffort', () => {
  test('accepts all canonical levels and trims whitespace', () => {
    expect(parseReasoningEffort('off', '--reasoning-effort')).toBe('off')
    expect(parseReasoningEffort('low', '--reasoning-effort')).toBe('low')
    expect(parseReasoningEffort('medium', '--reasoning-effort')).toBe('medium')
    expect(parseReasoningEffort('high', '--reasoning-effort')).toBe('high')
    expect(parseReasoningEffort(' xhigh ', '--reasoning-effort')).toBe('xhigh')
  })

  test('rejects unknown or differently-cased levels', () => {
    expect(() => parseReasoningEffort('none', '--reasoning-effort')).toThrow(
      'Invalid --reasoning-effort'
    )
    expect(() => parseReasoningEffort('HIGH', '--reasoning-effort')).toThrow(
      'Invalid --reasoning-effort'
    )
    expect(() => parseReasoningEffort('', '--reasoning-effort')).toThrow(
      'Invalid --reasoning-effort'
    )
  })

  test('parseReasoningEffortEnv treats missing/blank as unset and validates values', () => {
    expect(parseReasoningEffortEnv(undefined)).toBeUndefined()
    expect(parseReasoningEffortEnv('')).toBeUndefined()
    expect(parseReasoningEffortEnv('   ')).toBeUndefined()
    expect(parseReasoningEffortEnv(' high ')).toBe('high')
    expect(() => parseReasoningEffortEnv('turbo')).toThrow('Invalid KERN_REASONING_EFFORT')
  })
})

describe('resolveKnownModelContextWindow', () => {
  test('returns the built-in context window for known model ids', () => {
    expect(resolveKnownModelContextWindow('deepseek-flash')).toBe(1_048_576)
    expect(resolveKnownModelContextWindow('deepseek-v4.1-flash')).toBe(1_000_000)
  })

  test('returns undefined for unknown or empty model ids', () => {
    expect(resolveKnownModelContextWindow('unknown-model')).toBeUndefined()
    expect(resolveKnownModelContextWindow('')).toBeUndefined()
  })
})

describe('detectLocalModelContextWindow', () => {
  test('queries LM Studio API on localhost and returns the loaded context', async () => {
    const calls: string[] = []
    const fakeFetch = async (input: URL | string) => {
      calls.push(String(input))
      return new Response(JSON.stringify(MODELS_PAYLOAD), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }

    const result = await detectLocalModelContextWindow(
      'http://127.0.0.1:1234/v1',
      'qwen/qwen4-35b-a3b',
      fakeFetch
    )
    expect(result).toBe(498779)
    expect(calls).toEqual(['http://127.0.0.1:1234/api/v0/models'])
  })

  test('skips non-local endpoints without issuing a request', async () => {
    let called = 0
    const fakeFetch = async () => {
      called += 1
      throw new Error('should not be called')
    }

    expect(await detectLocalModelContextWindow('https://api.deepseek.com', 'm', fakeFetch)).toBe(
      undefined
    )
    expect(await detectLocalModelContextWindow('not a url', 'm', fakeFetch)).toBeUndefined()
    expect(called).toBe(0)
  })

  test('returns undefined on HTTP errors, network failures and malformed JSON', async () => {
    const notFound = async () => new Response('nope', { status: 404 })
    const networkError = async () => {
      throw new Error('network down')
    }
    const badJson = async () => new Response('not json', { status: 200 })

    expect(
      await detectLocalModelContextWindow('http://localhost:1234/v1', 'm', notFound)
    ).toBeUndefined()
    expect(
      await detectLocalModelContextWindow('http://127.0.0.1:1234/v1', 'm', networkError)
    ).toBeUndefined()
    expect(
      await detectLocalModelContextWindow('http://127.0.0.1:1234/v1', 'm', badJson)
    ).toBeUndefined()
  })
})

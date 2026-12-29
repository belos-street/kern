import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  computeFixtureHash,
  loadTasks,
  validateMockScenario,
  validateTaskDirectory
} from './task-loader.ts'

const tempDirs: string[] = []

function makeTempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'kern-eval-test-'))
  tempDirs.push(root)
  return root
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function writeTask(
  root: string,
  id: string,
  overrides: Record<string, unknown> = {},
  files: { verify?: string } = {}
): string {
  const dir = join(root, id)
  mkdirSync(join(dir, 'workspace/src'), { recursive: true })
  writeFileSync(join(dir, 'workspace/src/index.ts'), 'export const value = 1\n')
  writeFileSync(join(dir, 'prompt.md'), 'do the task\n')
  writeFileSync(
    join(dir, 'verify.ts'),
    files.verify ??
      "import { join } from 'node:path'\nconst path = join(process.env.EVAL_SANDBOX_DIR ?? '', 'workspace')\nvoid path\nprocess.exit(0)\n"
  )
  writeFileSync(
    join(dir, 'task.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        id,
        title: 'test task',
        category: 'bugfix',
        difficulty: 'easy',
        split: 'dev',
        steps: [{ prompt: 'prompt.md' }],
        verify: 'verify.ts',
        ...overrides
      },
      null,
      2
    )
  )
  return dir
}

describe('validateTaskDirectory', () => {
  test('loads a valid task with fixture hash', () => {
    const root = makeTempRoot()
    const dir = writeTask(root, 'ok-task')
    const result = validateTaskDirectory(dir, 'ok-task')
    expect(result.errors).toEqual([])
    expect(result.task?.manifest.id).toBe('ok-task')
    expect(result.task?.fixtureHash).toMatch(/^[0-9a-f]{16}$/)
  })

  test('rejects disallowed step args', () => {
    const root = makeTempRoot()
    const dir = writeTask(root, 'bad-args', {
      steps: [{ prompt: 'prompt.md', args: ['--session', 'x.jsonl'] }]
    })
    const result = validateTaskDirectory(dir, 'bad-args')
    expect(result.errors.some((error) => error.includes('仅允许 [] 或 ["--continue"]'))).toBe(true)
  })

  test('rejects static import of workspace from verify.ts', () => {
    const root = makeTempRoot()
    const dir = writeTask(
      root,
      'static-import',
      {},
      {
        verify:
          "import { join } from 'node:path'\nimport { value } from './workspace/src/index.ts'\nvoid value\n"
      }
    )
    const result = validateTaskDirectory(dir, 'static-import')
    expect(result.errors.some((error) => error.includes('禁止静态 import'))).toBe(true)
  })

  test('requires mockScript for mock provider and validates mock schema', () => {
    const root = makeTempRoot()
    const missing = writeTask(root, 'mock-missing', { provider: 'mock' })
    expect(
      validateTaskDirectory(missing, 'mock-missing').errors.some((error) =>
        error.includes('mockScript')
      )
    ).toBe(true)

    const badMock = writeTask(root, 'mock-bad', {
      provider: 'mock',
      mockScript: 'mock.json'
    })
    writeFileSync(join(badMock, 'mock.json'), JSON.stringify({ schemaVersion: 1, responses: [] }))
    const result = validateTaskDirectory(badMock, 'mock-bad')
    expect(result.errors.some((error) => error.includes('responses'))).toBe(true)
  })

  test('rejects sandbox/workspace and invalid verify path', () => {
    const root = makeTempRoot()
    const dir = writeTask(root, 'sandbox-conflict')
    mkdirSync(join(dir, 'sandbox/workspace'), { recursive: true })
    const result = validateTaskDirectory(dir, 'sandbox-conflict')
    expect(result.errors.some((error) => error.includes('sandbox/ 内禁止出现 workspace'))).toBe(
      true
    )

    const inside = writeTask(root, 'verify-in-workspace', { verify: 'workspace/verify.ts' })
    writeFileSync(join(inside, 'workspace/verify.ts'), 'process.exit(0)\n')
    const insideResult = validateTaskDirectory(inside, 'verify-in-workspace')
    expect(insideResult.errors.some((error) => error.includes('禁止位于 workspace/ 内'))).toBe(true)
  })
})

describe('loadTasks and fixture hash', () => {
  test('loads all tasks in sorted order and reports invalid directories', () => {
    const root = makeTempRoot()
    writeTask(root, 'b-task')
    writeTask(root, 'a-task')
    writeTask(root, 'broken-task', { schemaVersion: 99 })
    const { tasks, errors } = loadTasks(root)
    expect(tasks.map((task) => task.manifest.id)).toEqual(['a-task', 'b-task'])
    expect(errors.some((error) => error.includes('schemaVersion'))).toBe(true)
  })

  test('fixture hash changes when workspace content changes', () => {
    const root = makeTempRoot()
    const dir = writeTask(root, 'hash-task')
    const first = computeFixtureHash(dir)
    writeFileSync(join(dir, 'workspace/src/index.ts'), 'export const value = 2\n')
    const second = computeFixtureHash(dir)
    expect(second).not.toBe(first)
  })
})

describe('validateMockScenario', () => {
  test('accepts supported response kinds and rejects invalid kind', () => {
    const valid = validateMockScenario(
      {
        schemaVersion: 1,
        onExhausted: 'repeatLast',
        responses: [
          { kind: 'text', text: 'hi', usage: { prompt_tokens: 3, completion_tokens: 1 } },
          { kind: 'toolCall', toolCalls: [{ name: 'bash', arguments: { command: 'true' } }] },
          { kind: 'httpError', status: 500, body: 'boom' },
          { kind: 'streamError', text: 'partial' }
        ]
      },
      'mock'
    )
    expect(valid.errors).toEqual([])
    expect(valid.scenario?.responses).toHaveLength(4)

    const invalid = validateMockScenario(
      { schemaVersion: 1, responses: [{ kind: 'unknown' }] },
      'mock'
    )
    expect(invalid.errors.length).toBeGreaterThan(0)
  })
})

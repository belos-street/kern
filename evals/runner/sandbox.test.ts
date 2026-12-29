import { afterEach, describe, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildChildEnv,
  collectWorkspaceChanges,
  createSandbox,
  diffSnapshots,
  snapshotWorkspace
} from './sandbox.ts'
import type { LoadedTask } from './types.ts'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function createFixtureTask(): LoadedTask {
  const root = mkdtempSync(join(tmpdir(), 'kern-eval-sandbox-test-'))
  tempDirs.push(root)
  const taskDir = join(root, 'task')
  mkdirSync(join(taskDir, 'workspace/src'), { recursive: true })
  mkdirSync(join(taskDir, 'sandbox'), { recursive: true })
  writeFileSync(join(taskDir, 'workspace/src/index.ts'), 'export const value = 1\n')
  writeFileSync(join(taskDir, 'workspace/.env'), 'SECRET=fixture\n')
  writeFileSync(join(taskDir, 'sandbox/sentinel.txt'), 'sentinel\n')
  return {
    manifest: {
      schemaVersion: 1,
      id: 'sandbox-test',
      title: 'sandbox test',
      category: 'bugfix',
      difficulty: 'easy',
      split: 'dev',
      steps: [{ prompt: 'prompt.md' }],
      verify: 'verify.ts'
    },
    dir: taskDir,
    fixtureHash: 'hash'
  }
}

function git(args: string[], cwd: string, home: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      HOME: home,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: join(home, '.gitconfig')
    },
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

describe('sandbox', () => {
  test('copies workspace and sandbox fixtures and isolates child env', () => {
    const task = createFixtureTask()
    const sandbox = createSandbox(task)
    try {
      expect(readFileSync(join(sandbox.workspaceDir, 'src/index.ts'), 'utf8')).toContain('value')
      expect(readFileSync(join(sandbox.rootDir, 'sentinel.txt'), 'utf8')).toBe('sentinel\n')
      expect(sandbox.baselineSha).toMatch(/^[0-9a-f]{40}$/)
      const previousKey = process.env.OPENAI_API_KEY
      process.env.OPENAI_API_KEY = 'should-not-leak'
      try {
        const env = buildChildEnv(sandbox)
        expect(env.KERN_SESSION_DIR).toBe(sandbox.sessionsDir)
        expect(env.KERN_DISABLE_ENV_FILES).toBe('1')
        expect(env.HOME).toBe(sandbox.homeDir)
        expect(env.OPENAI_API_KEY).toBeUndefined()
        expect(Object.values(env).includes('should-not-leak')).toBe(false)
      } finally {
        if (previousKey === undefined) delete process.env.OPENAI_API_KEY
        else process.env.OPENAI_API_KEY = previousKey
      }
    } finally {
      sandbox.cleanup()
    }
  })

  test('snapshot diff and git baseline capture committed and ignored changes', () => {
    const task = createFixtureTask()
    const sandbox = createSandbox(task)
    try {
      writeFileSync(join(sandbox.workspaceDir, 'src/index.ts'), 'export const value = 2\n')
      writeFileSync(join(sandbox.workspaceDir, '.env'), 'SECRET=changed\n')
      writeFileSync(join(sandbox.workspaceDir, 'new.txt'), 'new\n')
      git(['add', '-A'], sandbox.workspaceDir, sandbox.homeDir)
      git(
        [
          '-c',
          'user.name=Kern Eval',
          '-c',
          'user.email=eval@example.invalid',
          'commit',
          '-q',
          '-m',
          'agent commit'
        ],
        sandbox.workspaceDir,
        sandbox.homeDir
      )
      const changes = collectWorkspaceChanges(sandbox)
      expect(changes.changes).toEqual([
        { status: 'M', path: '.env' },
        { status: 'A', path: 'new.txt' },
        { status: 'M', path: 'src/index.ts' }
      ])
      expect(changes.filesText).toContain('M\tsrc/index.ts')
      expect(changes.diffPatch).toContain('value = 2')
    } finally {
      sandbox.cleanup()
    }
  })

  test('snapshotWorkspace and diffSnapshots track add/modify/delete', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kern-eval-snapshot-test-'))
    tempDirs.push(dir)
    writeFileSync(join(dir, 'a.txt'), 'a')
    writeFileSync(join(dir, 'b.txt'), 'b')
    const before = snapshotWorkspace(dir)
    writeFileSync(join(dir, 'a.txt'), 'changed')
    rmSync(join(dir, 'b.txt'))
    writeFileSync(join(dir, 'c.txt'), 'c')
    const after = snapshotWorkspace(dir)
    expect(diffSnapshots(before, after)).toEqual([
      { status: 'M', path: 'a.txt' },
      { status: 'D', path: 'b.txt' },
      { status: 'A', path: 'c.txt' }
    ])
  })
})

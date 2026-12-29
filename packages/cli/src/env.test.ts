import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadEnvFiles } from './env.ts'

const tempDirs: string[] = []
const touchedKeys = new Set<string>()

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kern-env-'))
  tempDirs.push(dir)
  return dir
}

function trackKey(key: string): void {
  touchedKeys.add(key)
}

afterEach(() => {
  for (const key of touchedKeys) delete process.env[key]
  touchedKeys.clear()
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('loadEnvFiles', () => {
  test('parses quotes, export prefix, comments and skips invalid lines', () => {
    const root = makeTempDir()
    trackKey('KERN_TEST_QUOTED')
    trackKey('KERN_TEST_SINGLE')
    trackKey('KERN_TEST_EXPORT')
    trackKey('KERN_TEST_COMMENT')
    writeFileSync(
      join(root, '.env'),
      [
        '# 注释行',
        '',
        'KERN_TEST_QUOTED="hello # world"',
        "KERN_TEST_SINGLE='a=b'",
        'export KERN_TEST_EXPORT=plain',
        'KERN_TEST_COMMENT=value # 尾部说明',
        'NOT_A_VALID_KEY=1',
        '1BAD_KEY=2',
        'BROKEN_LINE'
      ].join('\n'),
      'utf8'
    )

    loadEnvFiles({ projectRoot: root, cwd: root })

    expect(process.env.KERN_TEST_QUOTED).toBe('hello # world')
    expect(process.env.KERN_TEST_SINGLE).toBe('a=b')
    expect(process.env.KERN_TEST_EXPORT).toBe('plain')
    expect(process.env.KERN_TEST_COMMENT).toBe('value')
  })

  test('never overrides existing shell environment variables by default', () => {
    const root = makeTempDir()
    const key = 'KERN_TEST_OVERRIDE_CHECK'
    trackKey(key)
    process.env[key] = 'from-shell'
    writeFileSync(join(root, '.env'), `${key}=from-dotenv\n`, 'utf8')

    loadEnvFiles({ projectRoot: root, cwd: root })
    expect(process.env[key]).toBe('from-shell')

    loadEnvFiles({ projectRoot: root, cwd: root, override: true })
    expect(process.env[key]).toBe('from-dotenv')
  })

  test('skips all env files when KERN_DISABLE_ENV_FILES=1', () => {
    const root = makeTempDir()
    const key = 'KERN_TEST_DISABLED'
    trackKey(key)
    writeFileSync(join(root, '.env'), `${key}=should-not-load\n`, 'utf8')
    process.env.KERN_DISABLE_ENV_FILES = '1'
    try {
      loadEnvFiles({ projectRoot: root, cwd: root })
      expect(process.env[key]).toBeUndefined()
    } finally {
      delete process.env.KERN_DISABLE_ENV_FILES
    }
  })

  test('prefers .env.local over .env and falls back to projectRoot', () => {
    const projectRoot = makeTempDir()
    const cwd = join(projectRoot, 'nested')
    mkdirSync(cwd, { recursive: true })
    const localKey = 'KERN_TEST_LOCAL_PRIORITY'
    const rootKey = 'KERN_TEST_ROOT_FALLBACK'
    trackKey(localKey)
    trackKey(rootKey)

    writeFileSync(join(projectRoot, '.env'), `${localKey}=root-env\n${rootKey}=from-root\n`, 'utf8')
    writeFileSync(join(cwd, '.env.local'), `${localKey}=cwd-local\n`, 'utf8')

    loadEnvFiles({ projectRoot, cwd })

    expect(process.env[localKey]).toBe('cwd-local')
    expect(process.env[rootKey]).toBe('from-root')
  })
})

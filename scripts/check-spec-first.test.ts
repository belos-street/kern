import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const scriptPath = resolve(import.meta.dir, 'check-spec-first.mjs')
const dirs: string[] = []

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kern-spec-first-'))
  dirs.push(dir)
  Bun.spawnSync(['git', 'init', '-q'], { cwd: dir })
  mkdirSync(join(dir, 'packages/x/src'), { recursive: true })
  for (const name of ['a.ts', 'b.ts', 'c.ts']) {
    writeFileSync(join(dir, 'packages/x/src', name), 'export const x = 1\n')
  }
  mkdirSync(join(dir, 'docs/changes/20261231-kern-1.0'), { recursive: true })
  writeFileSync(
    join(dir, 'docs/changes/20261231-kern-1.0/proposal.md'),
    '# Proposal\n\n> 状态：已确认\n'
  )
  Bun.spawnSync(['git', 'add', 'packages'], { cwd: dir })
  return dir
}

function runCheck(repo: string, message: string): number {
  const file = join(repo, 'commit-msg.txt')
  writeFileSync(file, message)
  const result = Bun.spawnSync([process.execPath, scriptPath, file], { cwd: repo })
  return result.exitCode
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('check-spec-first', () => {
  test('blocks 3 staged source files without change-id', () => {
    const repo = makeRepo()
    expect(runCheck(repo, 'feat(x): change without id')).toBe(1)
  })

  test('blocks fabricated change-id without proposal', () => {
    const repo = makeRepo()
    expect(runCheck(repo, 'feat(x): change (change/20990101-does-not-exist)')).toBe(1)
  })

  test('accepts real confirmed change-id with dots', () => {
    const repo = makeRepo()
    expect(runCheck(repo, 'feat(x): change (change/20261231-kern-1.0)')).toBe(0)
  })
})

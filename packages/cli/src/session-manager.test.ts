import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { AgentMessage } from '@kern/agent'
import { SessionManager } from './session-manager.ts'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kern-session-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function userMessage(text: string): AgentMessage {
  return { role: 'user', content: [{ type: 'text', text }], timestamp: 1 }
}

function assistantMessage(text: string): AgentMessage {
  return {
    role: 'assistant',
    content: [{ type: 'text', text }],
    api: 'faux',
    provider: 'faux',
    model: 'faux-1',
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2 },
    stopReason: 'stop',
    timestamp: 2
  }
}

describe('SessionManager', () => {
  test('creates a session file with header and appends entries as a tree', () => {
    const dir = makeTempDir()
    const cwd = '/Users/belos/project'
    const manager = SessionManager.create(cwd, { dir, id: 'test-session' })

    const file = manager.getSessionFile()!
    expect(file).toContain(join(dir, 'Users-belos-project'))
    expect(file.endsWith('_test-session.jsonl')).toBe(true)

    const initialLines = readFileSync(file, 'utf8').trim().split('\n')
    expect(initialLines).toHaveLength(1)
    expect(JSON.parse(initialLines[0]!)).toMatchObject({
      type: 'session',
      version: 1,
      id: 'test-session',
      cwd
    })

    const first = userMessage('hello')
    const second = assistantMessage('hi')
    const firstId = manager.appendMessage(first)
    const secondId = manager.appendMessage(second)

    expect(manager.getLeafId()).toBe(secondId)
    expect(manager.buildMessages()).toEqual([first, second])

    const lines = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>)
    expect(lines).toHaveLength(3)
    expect(lines[1]).toMatchObject({ type: 'message', id: firstId, parentId: null })
    expect(lines[2]).toMatchObject({ type: 'message', id: secondId, parentId: firstId })
    expect(manager.getBranch().map((entry) => entry.id)).toEqual([firstId, secondId])
  })

  test('createNewSession creates a sibling session file while preserving the old one', () => {
    const dir = makeTempDir()
    const cwd = '/tmp/project'
    const manager = SessionManager.create(cwd, { dir, id: 'first-session' })
    manager.appendMessage(userMessage('hello'))
    const oldFile = manager.getSessionFile()!

    const next = manager.createNewSession()
    const newFile = next.getSessionFile()!
    expect(newFile).not.toBe(oldFile)
    expect(dirname(newFile)).toBe(dirname(oldFile))
    expect(next.buildMessages()).toEqual([])
    expect(readFileSync(oldFile, 'utf8')).toContain('hello')
    expect(readFileSync(newFile, 'utf8').trim().split('\n')).toHaveLength(1)

    const inMemoryNext = SessionManager.inMemory(cwd).createNewSession()
    expect(inMemoryNext.getSessionFile()).toBeNull()
  })

  test('reopens a persisted session and restores the active branch', () => {
    const dir = makeTempDir()
    const manager = SessionManager.create('/tmp/project', { dir, id: 'resume-me' })
    const first = userMessage('hello')
    const second = assistantMessage('hi')
    manager.appendMessage(first)
    const lastId = manager.appendMessage(second)

    const reopened = SessionManager.open(manager.getSessionFile()!)
    expect(reopened.header).toEqual(manager.header)
    expect(reopened.getLeafId()).toBe(lastId)
    expect(reopened.buildMessages()).toEqual([first, second])
    expect(reopened.getSessionFile()).toBe(manager.getSessionFile())
  })

  test('supports in-memory sessions without touching disk', () => {
    const manager = SessionManager.inMemory('/tmp/project')
    expect(manager.getSessionFile()).toBeNull()
    const message = userMessage('only memory')
    manager.appendMessage(message)
    expect(manager.buildMessages()).toEqual([message])
    expect(manager.getBranch()).toHaveLength(1)
  })

  test('branches through setLeaf without deleting abandoned entries', () => {
    const manager = SessionManager.inMemory('/tmp/project')
    const first = userMessage('one')
    const second = assistantMessage('two')
    const firstId = manager.appendMessage(first)
    const secondId = manager.appendMessage(second)

    manager.setLeaf(firstId)
    const branchMessage = userMessage('branch')
    const branchId = manager.appendMessage(branchMessage)

    expect(manager.getLeafId()).toBe(branchId)
    expect(manager.buildMessages()).toEqual([first, branchMessage])
    expect(manager.buildMessages(secondId)).toEqual([first, second])
    expect(manager.getAllEntries()).toHaveLength(3)
    expect(() => manager.setLeaf('missing')).toThrow('Unknown session entry: missing')
  })

  test('rejects malformed session files', () => {
    const dir = makeTempDir()
    const missing = join(dir, 'missing.jsonl')
    expect(() => SessionManager.open(missing)).toThrow('Session file not found')

    const empty = join(dir, 'empty.jsonl')
    writeFileSync(empty, '', 'utf8')
    expect(() => SessionManager.open(empty)).toThrow('Session file is empty')

    const badHeader = join(dir, 'bad-header.jsonl')
    writeFileSync(badHeader, `${JSON.stringify({ type: 'other' })}\n`, 'utf8')
    expect(() => SessionManager.open(badHeader)).toThrow('Invalid session header')

    const unsupportedEntry = join(dir, 'bad-entry.jsonl')
    writeFileSync(
      unsupportedEntry,
      `${JSON.stringify({
        type: 'session',
        version: 1,
        id: 'x',
        timestamp: '2026-01-01T00:00:00.000Z',
        cwd: '/tmp'
      })}\n${JSON.stringify({ type: 'mystery' })}\n`,
      'utf8'
    )
    expect(() => SessionManager.open(unsupportedEntry)).toThrow(
      'Unsupported session entry type: mystery'
    )
  })
})

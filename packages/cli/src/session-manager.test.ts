import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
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
      version: 2,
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

    const badEntry = join(dir, 'bad-entry.jsonl')
    writeFileSync(
      badEntry,
      `${JSON.stringify({
        type: 'session',
        version: 2,
        id: 'x',
        timestamp: '2026-01-01T00:00:00.000Z',
        cwd: '/tmp'
      })}\n${JSON.stringify({ type: 'mystery' })}\n`,
      'utf8'
    )
    expect(() => SessionManager.open(badEntry)).toThrow('Invalid session entry')

    const invalidMessage = join(dir, 'bad-message.jsonl')
    writeFileSync(
      invalidMessage,
      `${JSON.stringify({
        type: 'session',
        version: 2,
        id: 'x',
        timestamp: '2026-01-01T00:00:00.000Z',
        cwd: '/tmp'
      })}\n${JSON.stringify({
        type: 'message',
        id: 'm1',
        parentId: null,
        timestamp: '2026-01-01T00:00:01.000Z',
        message: null
      })}\n`,
      'utf8'
    )
    expect(() => SessionManager.open(invalidMessage)).toThrow('Invalid session message entry')

    const unsupportedVersion = join(dir, 'bad-version.jsonl')
    writeFileSync(
      unsupportedVersion,
      `${JSON.stringify({
        type: 'session',
        version: 3,
        id: 'x',
        timestamp: '2026-01-01T00:00:00.000Z',
        cwd: '/tmp'
      })}\n`,
      'utf8'
    )
    expect(() => SessionManager.open(unsupportedVersion)).toThrow('Unsupported session version: 3')
  })

  test('accepts version 1 headers and preserves unknown entries as opaque tree nodes', () => {
    const dir = makeTempDir()
    const file = join(dir, 'legacy-unknown.jsonl')
    const first = userMessage('hello')
    const last = assistantMessage('world')
    const header = {
      type: 'session',
      version: 1,
      id: 'legacy',
      timestamp: '2026-01-01T00:00:00.000Z',
      cwd: '/tmp/project'
    }
    const entries = [
      {
        type: 'message',
        id: 'm1',
        parentId: null,
        timestamp: '2026-01-01T00:00:01.000Z',
        message: first
      },
      {
        type: 'future_entry',
        id: 'u1',
        parentId: 'm1',
        timestamp: '2026-01-01T00:00:02.000Z',
        payload: { k: 1 }
      },
      {
        type: 'message',
        id: 'm2',
        parentId: 'u1',
        timestamp: '2026-01-01T00:00:03.000Z',
        message: last
      }
    ]
    writeFileSync(file, [header, ...entries].map((line) => JSON.stringify(line)).join('\n') + '\n')

    const manager = SessionManager.open(file)
    expect(manager.header.version).toBe(1)
    expect(manager.getAllEntries().map((entry) => entry.type)).toEqual([
      'message',
      'unknown',
      'message'
    ])
    const unknown = manager.getAllEntries()[1]
    expect(unknown).toMatchObject({ type: 'unknown', originalType: 'future_entry', id: 'u1' })
    expect(manager.buildMessages()).toEqual([first, last])
    const appendedId = manager.appendMessage(userMessage('after unknown'))
    expect(manager.buildMessages()[2]).toMatchObject({ role: 'user' })
    expect(manager.getBranch().map((entry) => entry.id)).toEqual(['m1', 'u1', 'm2', appendedId])
  })

  test('rejects broken parent links on open and unknown leaf on getBranch', () => {
    const dir = makeTempDir()
    const file = join(dir, 'broken.jsonl')
    writeFileSync(
      file,
      `${JSON.stringify({
        type: 'session',
        version: 2,
        id: 'x',
        timestamp: '2026-01-01T00:00:00.000Z',
        cwd: '/tmp'
      })}\n${JSON.stringify({
        type: 'message',
        id: 'm1',
        parentId: 'missing-parent',
        timestamp: '2026-01-01T00:00:01.000Z',
        message: userMessage('orphan')
      })}\n`,
      'utf8'
    )
    expect(() => SessionManager.open(file)).toThrow('missing parent missing-parent')

    const manager = SessionManager.inMemory('/tmp')
    manager.appendMessage(userMessage('one'))
    expect(() => manager.getBranch('missing')).toThrow('Unknown session entry: missing')
  })

  test('buildMessages rebuilds summary + kept range + post-compaction messages', () => {
    const manager = SessionManager.inMemory('/tmp')
    const u1 = userMessage('u1')
    const a1 = assistantMessage('a1')
    const u2 = userMessage('u2')
    const a2 = assistantMessage('a2')
    manager.appendMessage(u1)
    const a1Id = manager.appendMessage(a1)
    const u2Id = manager.appendMessage(u2)
    manager.appendMessage(a2)
    expect(() => manager.appendCompaction('   ', null, 10)).toThrow('must not be empty')
    const compactionId = manager.appendCompaction('SUMMARY', u2Id, 123)
    expect(manager.getLeafId()).toBe(compactionId)
    expect(manager.getEntry(compactionId)).toMatchObject({
      type: 'compaction',
      summary: 'SUMMARY',
      firstKeptEntryId: u2Id,
      tokensBefore: 123
    })

    const messages = manager.buildMessages()
    expect(messages).toHaveLength(3)
    expect(messages[0]).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: '前情摘要：\nSUMMARY' }]
    })
    expect(messages[1]).toEqual(u2)
    expect(messages[2]).toEqual(a2)

    // 压缩后的后续消息接在 compaction entry 之后
    const u3 = userMessage('u3')
    manager.appendMessage(u3)
    expect(manager.buildMessages().slice(1)).toEqual([u2, a2, u3])
    expect(manager.buildMessages(a1Id)).toEqual([u1, a1])
  })

  test('rejects invalid firstKeptEntryId boundaries and previous-compaction overlap', () => {
    const manager = SessionManager.inMemory('/tmp')
    manager.appendMessage(userMessage('u1'))
    const a1 = assistantMessage('a1')
    a1.content = [{ type: 'toolCall', id: 'call-1', name: 'read', arguments: { path: 'x' } }]
    manager.appendMessage(a1)
    const toolResult: AgentMessage = {
      role: 'toolResult',
      toolCallId: 'call-1',
      toolName: 'read',
      content: [{ type: 'text', text: 'tool output' }],
      isError: false,
      timestamp: 3
    }
    const toolResultId = manager.appendMessage(toolResult)
    const u2 = userMessage('u2')
    const u2Id = manager.appendMessage(u2)

    expect(() => manager.appendCompaction('S', 'missing', 1)).toThrow('not on the active branch')
    expect(() => manager.appendCompaction('S', toolResultId, 1)).toThrow(
      'must point to a user or assistant message'
    )

    const compId = manager.appendCompaction('FIRST', u2Id, 10)
    const u1EntryId = manager.getBranch()[0]!.id
    manager.appendMessage(assistantMessage('a2'))
    // 指向第一次 compaction 之前的边界必须被拒绝
    expect(() => manager.appendCompaction('SECOND', u1EntryId, 10)).toThrow(
      'must come after the previous compaction entry'
    )
    // 合法边界（上一次压缩点之后的 user 消息）
    expect(compId).toBeTruthy()
  })

  test('rejects assistant boundary whose toolCalls lack matching toolResults', () => {
    const manager = SessionManager.inMemory('/tmp')
    manager.appendMessage(userMessage('u1'))
    const toolAssistant = assistantMessage('')
    toolAssistant.content = [
      { type: 'toolCall', id: 'call-missing', name: 'read', arguments: { path: 'x' } }
    ]
    const assistantId = manager.appendMessage(toolAssistant)
    expect(() => manager.appendCompaction('S', assistantId, 10)).toThrow(
      'assistant toolCall call-missing has no matching toolResult'
    )

    const okManager = SessionManager.inMemory('/tmp')
    okManager.appendMessage(userMessage('u1'))
    const okAssistant = assistantMessage('')
    okAssistant.content = [
      { type: 'toolCall', id: 'call-ok', name: 'read', arguments: { path: 'x' } }
    ]
    const okAssistantId = okManager.appendMessage(okAssistant)
    okManager.appendMessage({
      role: 'toolResult',
      toolCallId: 'call-ok',
      toolName: 'read',
      content: [{ type: 'text', text: 'result' }],
      isError: false,
      timestamp: 4
    })
    expect(okManager.appendCompaction('S', okAssistantId, 10)).toBeTruthy()
    const messages = okManager.buildMessages()
    expect(messages).toHaveLength(3)
    expect(messages[1]).toMatchObject({ role: 'assistant' })
    expect(messages[2]).toMatchObject({ role: 'toolResult', toolCallId: 'call-ok' })
  })

  test('two compactions only keep the latest summary and the new kept range', () => {
    const dir = makeTempDir()
    const cwd = '/tmp/two-compactions'
    const manager = SessionManager.create(cwd, { dir, id: 'two-compactions' })
    const u1 = userMessage('old-u1')
    const a1 = assistantMessage('old-a1')
    const u2 = userMessage('mid-u2')
    const a2 = assistantMessage('mid-a2')
    manager.appendMessage(u1)
    manager.appendMessage(a1)
    const u2Id = manager.appendMessage(u2)
    manager.appendMessage(a2)
    const firstCompaction = manager.appendCompaction('FIRST-SUMMARY', u2Id, 100)
    const u4 = userMessage('new-u4')
    const a4 = assistantMessage('new-a4')
    const u4Id = manager.appendMessage(u4)
    manager.appendMessage(a4)

    const secondCompaction = manager.appendCompaction('SECOND-SUMMARY', u4Id, 200)
    expect(secondCompaction).not.toBe(firstCompaction)
    const messages = manager.buildMessages()
    expect(messages).toHaveLength(3)
    expect(messages[0]).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: '前情摘要：\nSECOND-SUMMARY' }]
    })
    expect(messages[1]).toEqual(u4)
    expect(messages[2]).toEqual(a4)
    expect(JSON.stringify(messages)).not.toContain('mid-u2')
    expect(JSON.stringify(messages)).not.toContain('FIRST-SUMMARY')

    const reopened = SessionManager.open(manager.getSessionFile()!)
    expect(reopened.buildMessages()).toEqual(messages)
  })

  test('buildMessages rejects handcrafted compaction entries with invalid boundaries', () => {
    const dir = makeTempDir()
    const file = join(dir, 'invalid-compaction.jsonl')
    const header = {
      type: 'session',
      version: 2,
      id: 'x',
      timestamp: '2026-01-01T00:00:00.000Z',
      cwd: '/tmp/project'
    }
    const entries = [
      {
        type: 'message',
        id: 'm1',
        parentId: null,
        timestamp: '2026-01-01T00:00:01.000Z',
        message: userMessage('hello')
      },
      {
        type: 'compaction',
        id: 'c1',
        parentId: 'm1',
        timestamp: '2026-01-01T00:00:02.000Z',
        summary: 'SUM',
        firstKeptEntryId: 'missing',
        tokensBefore: 10
      }
    ]
    writeFileSync(file, [header, ...entries].map((line) => JSON.stringify(line)).join('\n') + '\n')
    const manager = SessionManager.open(file)
    expect(() => manager.buildMessages()).toThrow('not on the active branch')
  })

  test('custom entries stay on the branch but never enter model messages', () => {
    const manager = SessionManager.inMemory('/tmp')
    const u1 = userMessage('u1')
    manager.appendMessage(u1)
    manager.appendCustom('todo', [{ content: 'do it', status: 'pending' }])
    manager.appendCustom('git-snapshot', { sha: 'abc123' })
    const u2 = userMessage('u2')
    manager.appendMessage(u2)

    expect(manager.buildMessages()).toEqual([u1, u2])
    expect(manager.getCustomEntries('todo')).toHaveLength(1)
    expect(manager.getCustomEntries('todo')[0]).toMatchObject({
      type: 'custom',
      customType: 'todo',
      data: [{ content: 'do it', status: 'pending' }]
    })
    expect(manager.getCustomEntries('git-snapshot')[0]).toMatchObject({ data: { sha: 'abc123' } })
    expect(manager.getCustomEntries('missing')).toEqual([])
    expect(manager.getCustomEntries()).toHaveLength(2)
    expect(manager.getBranch().map((entry) => entry.type)).toEqual([
      'message',
      'custom',
      'custom',
      'message'
    ])
  })

  test('fork copies all entry types on the active branch to a new session file', () => {
    const dir = makeTempDir()
    const manager = SessionManager.create('/tmp/project', { dir, id: 'original' })
    const u1 = userMessage('u1')
    const u1Id = manager.appendMessage(u1)
    manager.appendMessage(assistantMessage('a1'))
    manager.appendCustom('todo', { items: ['x'] })
    manager.appendCompaction('SUM', u1Id, 10)
    manager.appendMessage(userMessage('u2'))
    const originalFile = manager.getSessionFile()!
    const originalContent = readFileSync(originalFile, 'utf8')
    const originalEntries = manager.getAllEntries()
    const originalMessages = manager.buildMessages()
    const originalLeaf = manager.getLeafId()

    const forked = manager.fork()
    const forkedFile = forked.getSessionFile()!
    expect(forkedFile).not.toBe(originalFile)
    expect(forked.header.id).not.toBe(manager.header.id)
    expect(forked.header.parentSession).toBe(originalFile)
    expect(forked.getAllEntries().map((entry) => entry.id)).toEqual(
      originalEntries.map((entry) => entry.id)
    )
    expect(forked.getAllEntries().map((entry) => entry.type)).toEqual(
      originalEntries.map((entry) => entry.type)
    )
    expect(forked.getLeafId()).toBe(originalLeaf)
    expect(forked.buildMessages()).toEqual(originalMessages)
    expect(forked.getCustomEntries('todo')[0]).toMatchObject({ data: { items: ['x'] } })
    expect(readFileSync(originalFile, 'utf8')).toBe(originalContent)

    const reopenedFork = SessionManager.open(forkedFile)
    expect(reopenedFork.buildMessages()).toEqual(originalMessages)
    expect(reopenedFork.getCustomEntries('todo')).toHaveLength(1)

    const inMemory = SessionManager.inMemory('/tmp/project')
    inMemory.appendMessage(userMessage('mem'))
    const inMemoryFork = inMemory.fork()
    expect(inMemoryFork.getSessionFile()).toBeNull()
    expect(inMemoryFork.buildMessages()).toEqual(inMemory.buildMessages())
    expect(inMemoryFork.header.parentSession).toBeUndefined()
  })

  test('upgrades a v1 header to v2 when appending a v2-only entry', () => {
    const dir = makeTempDir()
    const file = join(dir, 'upgrade.jsonl')
    const header = {
      type: 'session',
      version: 1,
      id: 'legacy',
      timestamp: '2026-01-01T00:00:00.000Z',
      cwd: '/tmp/project'
    }
    const messageEntry = {
      type: 'message',
      id: 'm1',
      parentId: null,
      timestamp: '2026-01-01T00:00:01.000Z',
      message: userMessage('hello')
    }
    writeFileSync(file, `${JSON.stringify(header)}\n${JSON.stringify(messageEntry)}\n`, 'utf8')
    const manager = SessionManager.open(file)
    expect(manager.header.version).toBe(1)
    manager.appendCompaction('SUMMARY', null, 10)
    const lines = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; version?: number })
    expect(lines[0]?.version).toBe(2)
    expect(lines.map((line) => line.type)).toEqual(['session', 'message', 'compaction'])
    expect(SessionManager.open(file).header.version).toBe(2)
    expect(SessionManager.open(file).buildMessages()[0]).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: '前情摘要：\nSUMMARY' }]
    })
  })

  test('does not mutate memory or leaf when appending to disk fails', () => {
    const dir = makeTempDir()
    const manager = SessionManager.create('/tmp/project', { dir, id: 'disk-fail' })
    manager.appendMessage(userMessage('hello'))
    const entriesBefore = manager.getAllEntries()
    const leafBefore = manager.getLeafId()
    rmSync(dir, { recursive: true, force: true })
    expect(() => manager.appendMessage(userMessage('lost'))).toThrow()
    expect(() => manager.appendCompaction('SUM', null, 10)).toThrow()
    expect(manager.getAllEntries()).toEqual(entriesBefore)
    expect(manager.getLeafId()).toBe(leafBefore)
  })

  test('validates compaction tokensBefore as non-negative finite number', () => {
    const manager = SessionManager.inMemory('/tmp')
    manager.appendMessage(userMessage('u'))
    expect(() => manager.appendCompaction('S', null, -1)).toThrow('non-negative finite number')
    expect(() => manager.appendCompaction('S', null, Number.NaN)).toThrow(
      'non-negative finite number'
    )
  })

  test('list returns cwd sessions sorted by mtime and reports invalid files', () => {
    const dir = makeTempDir()
    const cwd = '/tmp/list-project'
    const older = SessionManager.create(cwd, { dir, id: 'older' })
    const olderFile = older.getSessionFile()!
    const newer = SessionManager.create(cwd, { dir, id: 'newer' })
    const newerFile = newer.getSessionFile()!
    const olderTime = new Date('2026-01-01T00:00:00.000Z')
    const newerTime = new Date('2026-01-02T00:00:00.000Z')
    utimesSync(olderFile, olderTime, olderTime)
    utimesSync(newerFile, newerTime, newerTime)

    const sameDir = join(dir, cwd.replace(/^[/\\:]/, '').replace(/[/\\:]/g, '-'))
    const brokenFile = join(sameDir, 'broken.jsonl')
    writeFileSync(brokenFile, 'not json\n', 'utf8')
    const otherCwdFile = join(sameDir, 'other-cwd.jsonl')
    writeFileSync(
      otherCwdFile,
      `${JSON.stringify({
        type: 'session',
        version: 2,
        id: 'other',
        timestamp: '2026-01-03T00:00:00.000Z',
        cwd: '/tmp/other-project'
      })}\n`,
      'utf8'
    )
    utimesSync(
      otherCwdFile,
      new Date('2026-01-03T00:00:00.000Z'),
      new Date('2026-01-03T00:00:00.000Z')
    )

    const invalid: string[] = []
    const list = SessionManager.list(cwd, { dir, onInvalid: (file) => invalid.push(file) })
    expect(list.map((item) => item.file)).toEqual([newerFile, olderFile])
    expect(list[0]?.header.id).toBe('newer')
    expect(invalid).toEqual([brokenFile])
    expect(SessionManager.list('/tmp/no-such-cwd', { dir })).toEqual([])
  })
})

/**
 * 会话持久化：JSONL 文件，第一行是 session header，之后每行一个带 id/parentId 的 entry。
 * 对齐 PI 的 SessionManager 最小切片：v0.1 只实现单分支追加与恢复，但字段和树结构从一开始就按 PI 协议设计。
 */

import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { AgentMessage } from '@kern/agent'

export const SESSION_VERSION = 1

export interface SessionHeader {
  type: 'session'
  version: number
  id: string
  timestamp: string
  cwd: string
}

export interface SessionMessageEntry {
  type: 'message'
  id: string
  parentId: string | null
  timestamp: string
  message: AgentMessage
}

/** v0.1 只有消息 entry；后续 compaction / model_change 等在这里扩展联合类型。 */
export type SessionEntry = SessionMessageEntry

export interface SessionManagerOptions {
  /** 覆盖会话存储根目录，默认 KERN_SESSION_DIR 或 ~/.kern/sessions。 */
  dir?: string
  id?: string
}

function encodeCwd(cwd: string): string {
  return cwd.replace(/^[/\\:]/, '').replace(/[/\\:]/g, '-')
}

function fileTimestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-')
}

function resolveSessionsDir(dir?: string): string {
  return dir ?? process.env.KERN_SESSION_DIR ?? join(homedir(), '.kern', 'sessions')
}

function parseHeader(line: string): SessionHeader {
  const value = JSON.parse(line) as Partial<SessionHeader>
  if (value.type !== 'session') throw new Error('Invalid session header: missing type "session"')
  if (typeof value.version !== 'number') throw new Error('Invalid session header: missing version')
  if (
    typeof value.id !== 'string' ||
    typeof value.timestamp !== 'string' ||
    typeof value.cwd !== 'string'
  ) {
    throw new Error('Invalid session header: missing id/timestamp/cwd')
  }
  return {
    type: 'session',
    version: value.version,
    id: value.id,
    timestamp: value.timestamp,
    cwd: value.cwd
  }
}

function parseEntry(line: string): SessionEntry {
  const value = JSON.parse(line) as Partial<SessionMessageEntry> & { type?: string }
  if (value.type !== 'message') {
    throw new Error(`Unsupported session entry type: ${String(value.type)}`)
  }
  if (
    typeof value.id !== 'string' ||
    typeof value.timestamp !== 'string' ||
    !('parentId' in value) ||
    value.message === undefined
  ) {
    throw new Error('Invalid session message entry')
  }
  return {
    type: 'message',
    id: value.id,
    parentId: value.parentId ?? null,
    timestamp: value.timestamp,
    message: value.message
  }
}

export class SessionManager {
  readonly header: SessionHeader
  private sessionFile: string | null
  private entries: SessionEntry[] = []
  private entryById = new Map<string, SessionEntry>()
  private leafId: string | null = null

  private constructor(
    header: SessionHeader,
    sessionFile: string | null,
    private readonly sessionsRoot: string | null = null
  ) {
    this.header = header
    this.sessionFile = sessionFile
  }

  /** 新建持久化会话文件并写入 header。 */
  static create(cwd: string, options: SessionManagerOptions = {}): SessionManager {
    const id = options.id ?? randomUUID()
    const now = new Date()
    const header: SessionHeader = {
      type: 'session',
      version: SESSION_VERSION,
      id,
      timestamp: now.toISOString(),
      cwd
    }
    const sessionsRoot = resolveSessionsDir(options.dir)
    const file = join(sessionsRoot, encodeCwd(cwd), `${fileTimestamp(now)}_${id}.jsonl`)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify(header)}\n`, 'utf8')
    return new SessionManager(header, file, sessionsRoot)
  }

  /** 打开已有 JSONL 会话，恢复 entry 树并把叶子定位到最后一条。 */
  static open(path: string): SessionManager {
    if (!existsSync(path)) throw new Error(`Session file not found: ${path}`)
    const lines = readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
    if (lines.length === 0) throw new Error(`Session file is empty: ${path}`)
    const header = parseHeader(lines[0]!)
    const parentDir = dirname(path)
    const sessionsRoot =
      basename(parentDir) === encodeCwd(header.cwd) ? dirname(parentDir) : resolveSessionsDir()
    const manager = new SessionManager(header, path, sessionsRoot)
    for (const line of lines.slice(1)) {
      manager.applyEntry(parseEntry(line))
    }
    return manager
  }

  /** 纯内存会话，不落盘（测试 / SDK 用）。 */
  static inMemory(cwd = process.cwd()): SessionManager {
    const header: SessionHeader = {
      type: 'session',
      version: SESSION_VERSION,
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      cwd
    }
    return new SessionManager(header, null, null)
  }

  /** 新建同目录下的下一个会话文件（旧文件保留；内存会话仍返回内存会话）。 */
  createNewSession(): SessionManager {
    if (this.sessionFile === null || this.sessionsRoot === null) {
      return SessionManager.inMemory(this.header.cwd)
    }
    return SessionManager.create(this.header.cwd, { dir: this.sessionsRoot })
  }

  getSessionFile(): string | null {
    return this.sessionFile
  }

  getLeafId(): string | null {
    return this.leafId
  }

  getAllEntries(): SessionEntry[] {
    return this.entries.slice()
  }

  /** 当前 active branch（从根到指定叶子）。 */
  getBranch(leafId: string | null = this.leafId): SessionEntry[] {
    if (leafId === null) return []
    const branch: SessionEntry[] = []
    let current = this.entryById.get(leafId)
    while (current) {
      branch.push(current)
      current = current.parentId === null ? undefined : this.entryById.get(current.parentId)
    }
    return branch.reverse()
  }

  /** active branch 上的消息序列，用于恢复 Agent 上下文。 */
  buildMessages(leafId: string | null = this.leafId): AgentMessage[] {
    return this.getBranch(leafId)
      .filter((entry): entry is SessionMessageEntry => entry.type === 'message')
      .map((entry) => entry.message)
  }

  /** 把叶子切到树上任意已存在的 entry（为后续 branch / fork 预留）。 */
  setLeaf(entryId: string | null): void {
    if (entryId !== null && !this.entryById.has(entryId)) {
      throw new Error(`Unknown session entry: ${entryId}`)
    }
    this.leafId = entryId
  }

  /** 追加一条消息 entry 到当前叶子之后，并同步落盘。 */
  appendMessage(message: AgentMessage): string {
    const entry: SessionMessageEntry = {
      type: 'message',
      id: this.generateEntryId(),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      message
    }
    this.applyEntry(entry)
    if (this.sessionFile) {
      appendFileSync(this.sessionFile, `${JSON.stringify(entry)}\n`, 'utf8')
    }
    return entry.id
  }

  private applyEntry(entry: SessionEntry): void {
    this.entries.push(entry)
    this.entryById.set(entry.id, entry)
    this.leafId = entry.id
  }

  private generateEntryId(): string {
    let id = randomUUID().replace(/-/g, '').slice(0, 8)
    while (this.entryById.has(id)) {
      id = randomUUID().replace(/-/g, '').slice(0, 8)
    }
    return id
  }
}

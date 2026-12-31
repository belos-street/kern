/**
 * 会话持久化：JSONL 文件，第一行是 session header，之后每行一个带 id/parentId 的 entry。
 * M5b：entry 扩展为 message / compaction / custom / reserved / unknown(opaque)，
 * 支持 compaction 上下文重建、树完整性校验、fork 与按 mtime 的会话列表。
 */

import { randomUUID } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import type { AgentMessage } from '@kern/agent'
import { createCompactionSummaryMessage } from './compaction.ts'
import { normalizeToolResultPairs } from './tool-pairs.ts'

export const SESSION_VERSION = 2

export interface SessionHeader {
  type: 'session'
  version: number
  id: string
  timestamp: string
  cwd: string
  /** fork 时记录来源会话文件路径。 */
  parentSession?: string
}

export interface SessionEntryBase {
  id: string
  parentId: string | null
  timestamp: string
}

export interface SessionMessageEntry extends SessionEntryBase {
  type: 'message'
  message: AgentMessage
}

export interface SessionCompactionEntry extends SessionEntryBase {
  type: 'compaction'
  summary: string
  firstKeptEntryId: string | null
  tokensBefore: number
}

export interface SessionCustomEntry extends SessionEntryBase {
  type: 'custom'
  customType: string
  data: unknown
}

/** reserved（M5b 不生产，仅保留联合类型位置）。 */
export interface SessionModelChangeEntry extends SessionEntryBase {
  type: 'model_change'
  provider: string
  modelId: string
}

export interface SessionBranchSummaryEntry extends SessionEntryBase {
  type: 'branch_summary'
  fromId: string
  summary: string
}

export interface SessionLabelEntry extends SessionEntryBase {
  type: 'label'
  targetId: string
  label?: string
}

/** 未知 entry 的 opaque 包装：保留在树里以维持 parentId 链，不产出模型消息。 */
export interface SessionUnknownEntry extends SessionEntryBase {
  type: 'unknown'
  originalType: string
  raw: Record<string, unknown>
}

export type SessionEntry =
  | SessionMessageEntry
  | SessionCompactionEntry
  | SessionCustomEntry
  | SessionModelChangeEntry
  | SessionBranchSummaryEntry
  | SessionLabelEntry
  | SessionUnknownEntry

export interface SessionManagerOptions {
  /** 覆盖会话存储根目录，默认 KERN_SESSION_DIR 或 ~/.kern/sessions。 */
  dir?: string
  id?: string
}

export interface SessionListEntry {
  file: string
  header: SessionHeader
  mtimeMs: number
}

export interface SessionListOptions {
  dir?: string
  onInvalid?: (file: string, error: unknown) => void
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 只读取 JSONL 首行（header），避免 list 扫描长会话时把整个文件读进内存。 */
function readFirstLine(file: string): string {
  const fd = openSync(file, 'r')
  const chunks: Buffer[] = []
  const buffer = Buffer.alloc(4096)
  let total = 0
  const MAX_HEADER_BYTES = 1024 * 1024
  try {
    while (total < MAX_HEADER_BYTES) {
      const bytes = readSync(fd, buffer, 0, buffer.length, null)
      if (bytes <= 0) break
      const slice = Buffer.from(buffer.subarray(0, bytes))
      const newlineIndex = slice.indexOf(0x0a)
      if (newlineIndex !== -1) {
        chunks.push(slice.subarray(0, newlineIndex))
        return Buffer.concat(chunks).toString('utf8').replace(/\r$/, '')
      }
      chunks.push(slice)
      total += bytes
    }
  } finally {
    closeSync(fd)
  }
  const joined = Buffer.concat(chunks).toString('utf8').replace(/\r$/, '').trim()
  if (joined === '') throw new Error('Session file is empty')
  return joined
}

function parseHeader(line: string): SessionHeader {
  const parsed: unknown = JSON.parse(line)
  if (!isRecord(parsed)) throw new Error('Invalid session header')
  const value = parsed as Partial<SessionHeader>
  if (value.type !== 'session') throw new Error('Invalid session header: missing type "session"')
  if (typeof value.version !== 'number') throw new Error('Invalid session header: missing version')
  if (value.version !== 1 && value.version !== 2) {
    throw new Error(`Unsupported session version: ${value.version}`)
  }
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
    cwd: value.cwd,
    ...(typeof value.parentSession === 'string' ? { parentSession: value.parentSession } : {})
  }
}

function parseEntryBase(value: Record<string, unknown>): SessionEntryBase {
  if (
    typeof value.id !== 'string' ||
    typeof value.timestamp !== 'string' ||
    !('parentId' in value) ||
    !(value.parentId === null || typeof value.parentId === 'string')
  ) {
    throw new Error('Invalid session entry: missing id/parentId/timestamp')
  }
  return { id: value.id, parentId: value.parentId, timestamp: value.timestamp }
}

function parseEntry(line: string): SessionEntry {
  const parsed: unknown = JSON.parse(line)
  if (!isRecord(parsed)) throw new Error('Invalid session entry')
  const value = parsed
  const base = parseEntryBase(value)
  switch (value.type) {
    case 'message':
      if (!isRecord(value.message) || typeof value.message.role !== 'string') {
        throw new Error('Invalid session message entry')
      }
      if (
        (value.message.role === 'assistant' || value.message.role === 'toolResult') &&
        !Array.isArray(value.message.content)
      ) {
        throw new Error('Invalid session message entry: content must be an array')
      }
      return { ...base, type: 'message', message: value.message as unknown as AgentMessage }
    case 'compaction': {
      if (
        typeof value.summary !== 'string' ||
        !(value.firstKeptEntryId === null || typeof value.firstKeptEntryId === 'string') ||
        typeof value.tokensBefore !== 'number' ||
        !Number.isFinite(value.tokensBefore)
      ) {
        throw new Error('Invalid session compaction entry')
      }
      return {
        ...base,
        type: 'compaction',
        summary: value.summary,
        firstKeptEntryId: value.firstKeptEntryId,
        tokensBefore: value.tokensBefore
      }
    }
    case 'custom':
      if (typeof value.customType !== 'string') {
        throw new Error('Invalid session custom entry')
      }
      return {
        ...base,
        type: 'custom',
        customType: value.customType,
        data: 'data' in value ? value.data : null
      }
    case 'model_change':
      if (typeof value.provider !== 'string' || typeof value.modelId !== 'string') {
        throw new Error('Invalid session model_change entry')
      }
      return { ...base, type: 'model_change', provider: value.provider, modelId: value.modelId }
    case 'branch_summary':
      if (typeof value.fromId !== 'string' || typeof value.summary !== 'string') {
        throw new Error('Invalid session branch_summary entry')
      }
      return { ...base, type: 'branch_summary', fromId: value.fromId, summary: value.summary }
    case 'label':
      if (typeof value.targetId !== 'string') throw new Error('Invalid session label entry')
      return {
        ...base,
        type: 'label',
        targetId: value.targetId,
        ...(typeof value.label === 'string' ? { label: value.label } : {})
      }
    default: {
      const originalType =
        typeof value.type === 'string' && value.type !== '' ? value.type : 'unknown'
      return { ...base, type: 'unknown', originalType, raw: value }
    }
  }
}

function isSafeCompactionBoundary(entry: SessionEntry): boolean {
  return (
    entry.type === 'message' &&
    (entry.message.role === 'user' || entry.message.role === 'assistant')
  )
}

function serializeEntry(entry: SessionEntry): Record<string, unknown> {
  if (entry.type === 'unknown') return entry.raw
  return { ...entry }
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

  /** 按 mtime 降序列出某个 cwd 的会话文件（header.cwd 必须匹配；损坏文件跳过并回调）。 */
  static list(cwd: string, options: SessionListOptions = {}): SessionListEntry[] {
    const dir = join(resolveSessionsDir(options.dir), encodeCwd(cwd))
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return []
    const results: SessionListEntry[] = []
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.jsonl')) continue
      const file = join(dir, name)
      try {
        const firstLine = readFirstLine(file)
        const header = parseHeader(firstLine)
        if (resolve(header.cwd) !== resolve(cwd)) continue
        results.push({ file, header, mtimeMs: statSync(file).mtimeMs })
      } catch (error) {
        options.onInvalid?.(file, error)
      }
    }
    results.sort(
      (left, right) =>
        right.mtimeMs - left.mtimeMs ||
        (left.file < right.file ? 1 : left.file > right.file ? -1 : 0)
    )
    return results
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

  getEntry(entryId: string): SessionEntry | undefined {
    return this.entryById.get(entryId)
  }

  /** 当前 active branch（从根到指定叶子）；未知 leaf / 断链 / 环显式报错。 */
  getBranch(leafId: string | null = this.leafId): SessionEntry[] {
    if (leafId === null) return []
    if (!this.entryById.has(leafId)) {
      throw new Error(`Unknown session entry: ${leafId}`)
    }
    const branch: SessionEntry[] = []
    const visited = new Set<string>()
    let current: SessionEntry | undefined = this.entryById.get(leafId)
    while (current) {
      if (visited.has(current.id)) {
        throw new Error(`Session tree cycle detected at entry: ${current.id}`)
      }
      visited.add(current.id)
      branch.push(current)
      if (current.parentId === null) break
      const parent = this.entryById.get(current.parentId)
      if (!parent) {
        throw new Error(
          `Broken session branch: missing parent entry ${current.parentId} for ${current.id}`
        )
      }
      current = parent
    }
    return branch.reverse()
  }

  /**
   * active branch 对应的模型消息序列。
   * 存在 compaction 时：摘要消息 + 保留区间消息 + compaction 之后的后续消息。
   */
  buildMessages(leafId: string | null = this.leafId): AgentMessage[] {
    const branch = this.getBranch(leafId)
    let lastCompactionIndex = -1
    for (let i = 0; i < branch.length; i++) {
      if (branch[i]?.type === 'compaction') lastCompactionIndex = i
    }
    if (lastCompactionIndex === -1) {
      const rawMessages = branch
        .filter((entry): entry is SessionMessageEntry => entry.type === 'message')
        .map((entry) => entry.message)
      return normalizeToolResultPairs(rawMessages)
    }

    const compaction = branch[lastCompactionIndex] as SessionCompactionEntry
    const keptStart = this.findKeptStartIndex(
      branch,
      lastCompactionIndex,
      compaction.firstKeptEntryId
    )
    const parsedTimestamp = Date.parse(compaction.timestamp)
    const messages: AgentMessage[] = [
      createCompactionSummaryMessage(
        compaction.summary,
        Number.isFinite(parsedTimestamp) ? parsedTimestamp : Date.now()
      )
    ]
    for (let i = keptStart; i < lastCompactionIndex; i++) {
      const entry = branch[i]
      if (entry?.type === 'message') messages.push(entry.message)
    }
    for (let i = lastCompactionIndex + 1; i < branch.length; i++) {
      const entry = branch[i]
      if (entry?.type === 'message') messages.push(entry.message)
    }
    return normalizeToolResultPairs(messages)
  }

  /** 把叶子切到树上任意已存在的 entry。 */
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
    return this.appendEntry(entry)
  }

  /** 追加压缩 entry；追加前校验 firstKeptEntryId 是当前分支上的安全边界且在上次压缩点之后。 */
  appendCompaction(summary: string, firstKeptEntryId: string | null, tokensBefore: number): string {
    if (summary.trim() === '') throw new Error('Compaction summary must not be empty')
    if (!Number.isFinite(tokensBefore) || tokensBefore < 0) {
      throw new Error('Compaction tokensBefore must be a non-negative finite number')
    }
    const branch = this.getBranch()
    this.findKeptStartIndex(branch, branch.length, firstKeptEntryId)
    this.ensureVersion2()
    const entry: SessionCompactionEntry = {
      type: 'compaction',
      id: this.generateEntryId(),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      summary,
      firstKeptEntryId,
      tokensBefore
    }
    return this.appendEntry(entry)
  }

  appendCustom(customType: string, data: unknown): string {
    if (customType.trim() === '') throw new Error('Custom entry type must not be empty')
    this.ensureVersion2()
    const entry: SessionCustomEntry = {
      type: 'custom',
      id: this.generateEntryId(),
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      customType,
      data
    }
    return this.appendEntry(entry)
  }

  /** active branch 上的 custom entries（可按 customType 过滤）；不进入模型消息。 */
  getCustomEntries(customType?: string, leafId: string | null = this.leafId): SessionCustomEntry[] {
    return this.getBranch(leafId).filter(
      (entry): entry is SessionCustomEntry =>
        entry.type === 'custom' && (customType === undefined || entry.customType === customType)
    )
  }

  /**
   * 复制 active branch 上的全部 entry 到新会话文件（保留 id/parentId 链，header 写 parentSession）。
   * 内存会话返回复制后的新内存会话。
   */
  fork(): SessionManager {
    const branch = this.getBranch()
    const id = randomUUID()
    const now = new Date()
    const header: SessionHeader = {
      type: 'session',
      version: SESSION_VERSION,
      id,
      timestamp: now.toISOString(),
      cwd: this.header.cwd,
      ...(this.sessionFile !== null ? { parentSession: this.sessionFile } : {})
    }
    if (this.sessionFile !== null && this.sessionsRoot !== null) {
      const file = join(
        this.sessionsRoot,
        encodeCwd(header.cwd),
        `${fileTimestamp(now)}_${id}.jsonl`
      )
      mkdirSync(dirname(file), { recursive: true })
      const lines = [
        JSON.stringify(header),
        ...branch.map((entry) => JSON.stringify(serializeEntry(entry)))
      ]
      writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
      return SessionManager.open(file)
    }
    const manager = new SessionManager(header, null, null)
    for (const entry of branch) manager.applyEntry(entry)
    return manager
  }

  private appendEntry<T extends SessionEntry>(entry: T): string {
    this.validateEntryLink(entry)
    if (this.sessionFile) {
      appendFileSync(this.sessionFile, `${JSON.stringify(serializeEntry(entry))}\n`, 'utf8')
    }
    this.applyEntry(entry)
    return entry.id
  }

  private validateEntryLink(entry: SessionEntry): void {
    if (this.entryById.has(entry.id)) {
      throw new Error(`Duplicate session entry id: ${entry.id}`)
    }
    if (entry.parentId !== null && !this.entryById.has(entry.parentId)) {
      throw new Error(
        `Session tree is broken: missing parent ${entry.parentId} for entry ${entry.id}`
      )
    }
  }

  private applyEntry(entry: SessionEntry): void {
    this.validateEntryLink(entry)
    this.entries.push(entry)
    this.entryById.set(entry.id, entry)
    this.leafId = entry.id
  }

  /** 向 v1 会话文件追加 v2 专用 entry 前，把 header 首行升级为 version: 2。 */
  private ensureVersion2(): void {
    if (this.header.version >= SESSION_VERSION) return
    if (this.sessionFile !== null) {
      const raw = readFileSync(this.sessionFile, 'utf8')
      const lines = raw.split('\n')
      const headerIndex = lines.findIndex((line) => line.trim() !== '')
      if (headerIndex === -1) throw new Error('Session file is empty')
      lines[headerIndex] = JSON.stringify({ ...this.header, version: SESSION_VERSION })
      writeFileSync(this.sessionFile, lines.join('\n'), 'utf8')
    }
    this.header.version = SESSION_VERSION
  }

  private findKeptStartIndex(
    branch: SessionEntry[],
    compactionIndex: number,
    firstKeptEntryId: string | null
  ): number {
    if (firstKeptEntryId === null) return compactionIndex
    const keptIndex = branch.findIndex((entry) => entry.id === firstKeptEntryId)
    if (keptIndex === -1) {
      throw new Error(
        `Invalid compaction firstKeptEntryId: ${firstKeptEntryId} is not on the active branch`
      )
    }
    if (keptIndex >= compactionIndex) {
      throw new Error(
        `Invalid compaction firstKeptEntryId: ${firstKeptEntryId} must come before the compaction entry`
      )
    }
    const keptEntry = branch[keptIndex]
    if (!keptEntry || !isSafeCompactionBoundary(keptEntry)) {
      throw new Error(
        `Invalid compaction firstKeptEntryId: ${firstKeptEntryId} must point to a user or assistant message`
      )
    }
    for (let i = keptIndex; i < compactionIndex; i++) {
      if (branch[i]?.type === 'compaction') {
        throw new Error(
          `Invalid compaction firstKeptEntryId: ${firstKeptEntryId} must come after the previous compaction entry`
        )
      }
    }
    if (keptEntry.type === 'message' && keptEntry.message.role === 'assistant') {
      const toolCallIds = keptEntry.message.content
        .filter((block) => block.type === 'toolCall')
        .map((block) => block.id)
      if (toolCallIds.length > 0) {
        const resultIds = new Set<string>()
        for (let i = keptIndex + 1; i < compactionIndex; i++) {
          const entry = branch[i]
          if (entry?.type === 'message' && entry.message.role === 'toolResult') {
            resultIds.add(entry.message.toolCallId)
          }
        }
        for (const toolCallId of toolCallIds) {
          if (!resultIds.has(toolCallId)) {
            throw new Error(
              `Invalid compaction firstKeptEntryId: ${firstKeptEntryId} assistant toolCall ${toolCallId} has no matching toolResult`
            )
          }
        }
      }
    }
    return keptIndex
  }

  private generateEntryId(): string {
    let id = randomUUID().replace(/-/g, '').slice(0, 8)
    while (this.entryById.has(id)) {
      id = randomUUID().replace(/-/g, '').slice(0, 8)
    }
    return id
  }
}

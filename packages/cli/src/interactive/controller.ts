/**
 * InteractiveController：纯 TypeScript 交互控制器（不 import React / Ink，方便用 faux Provider 做单元测试）。
 * 负责把 Agent 事件流转成视图状态、处理斜杠命令、steer 插话、思考折叠模式与状态栏数据。
 */

import type { Message, ReasoningEffort } from '@kern/ai'
import type { AgentEvent, AgentMessage } from '@kern/agent'
import type {
  ChatEntry,
  ConfirmViewModel,
  OverlayViewModel,
  StatusFooterProps,
  ThinkingMode
} from '@kern/tui'
import type { AgentSession } from '../agent-session.ts'
import type { ExtensionRunner } from '../extensions/runner.ts'
import type { SessionEntry } from '../session-manager.ts'
import type { SkillInfo } from '../skills.ts'
import { expandSkillCommand } from '../skills-format.ts'
import { applyAgentEvent, createChatViewState, type ChatViewState } from './adapter.ts'
import { computeCacheHitRate, computeContextUsage, computeUsageTotals } from './stats-provider.ts'

export interface InteractiveViewState {
  entries: ChatEntry[]
  thinkingMode: ThinkingMode
  isStreaming: boolean
  streamingLabel?: string
  overlay: OverlayViewModel | null
  confirm: ConfirmViewModel | null
  history: string[]
  footer: StatusFooterProps
}

export interface InteractiveControllerOptions {
  cwdLabel: string
  gitBranch?: string
  reasoningEffort?: ReasoningEffort
  extensionRunner?: ExtensionRunner | null
  skills?: SkillInfo[]
  mcpLogs?: () => string[]
  onNewPrompt?: () => void
  onExit?: () => void
}

export class InteractiveController {
  private entries: ChatEntry[] = []
  private history: string[] = []
  private thinkingMode: ThinkingMode = 'auto'
  private isStreaming = false
  private streamingLabel: string | undefined
  private compacting = false
  private overlay: OverlayViewModel | null = null
  private confirmRequest: {
    title: string
    detail?: string
    resolve: (allow: boolean) => void
  } | null = null
  private closed = false
  private entrySeq = 0
  private currentGroup: ChatViewState | null = null
  private activeAssistantIndex = -1
  private readonly listeners = new Set<() => void>()
  private readonly unsubscribeSession: () => void
  private readonly unsubscribeAbort: () => void
  private exitedAfterAbort = false

  constructor(
    private readonly session: AgentSession,
    private readonly options: InteractiveControllerOptions
  ) {
    this.unsubscribeSession = session.subscribe((event) => {
      this.handleEvent(event)
    })
    this.unsubscribeAbort = session.onAbort(() => {
      if (this.confirmRequest) this.resolveConfirm(false)
    })
  }

  get exitCode(): number {
    return this.exitedAfterAbort ? 130 : 0
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getViewState(): InteractiveViewState {
    return {
      entries: this.entries,
      thinkingMode: this.thinkingMode,
      isStreaming: this.isStreaming,
      streamingLabel: this.streamingLabel,
      overlay: this.overlay,
      confirm: this.confirmRequest
        ? {
            title: this.confirmRequest.title,
            ...(this.confirmRequest.detail !== undefined
              ? { detail: this.confirmRequest.detail }
              : {})
          }
        : null,
      history: this.history,
      footer: this.buildFooter()
    }
  }

  async submit(rawText: string): Promise<void> {
    if (this.closed) return
    const originalText = rawText.trim()
    if (!originalText) return
    let text = originalText

    if (this.compacting) {
      this.overlay = {
        title: '正在压缩上下文',
        lines: ['请等待压缩完成，或按 Esc 取消当前压缩。']
      }
      this.emit()
      return
    }

    if (originalText.startsWith('/skill:')) {
      const expanded = expandSkillCommand(originalText, this.options.skills ?? [])
      if (!expanded.matched || expanded.text === undefined) {
        this.overlay = {
          title: '技能命令错误',
          lines: [expanded.matched && expanded.error ? expanded.error : '技能正文为空，无法展开。']
        }
        this.emit()
        return
      }
      text = expanded.text
    } else if (originalText.startsWith('/')) {
      try {
        await this.runCommand(originalText)
      } catch (error) {
        this.overlay = {
          title: '命令执行失败',
          lines: [error instanceof Error ? error.message : String(error)]
        }
        this.emit()
      }
      return
    }

    this.overlay = null
    if (this.history.at(-1) !== originalText) this.history = [...this.history, originalText]
    this.emit()

    try {
      if (this.session.agent.state.isStreaming) {
        this.session.agent.steer({
          role: 'user',
          content: [{ type: 'text', text }],
          timestamp: Date.now()
        })
      } else {
        this.options.onNewPrompt?.()
        await this.session.prompt(text)
        if (this.session.lastCompactionError) {
          this.overlay = {
            title: '自动压缩失败',
            lines: [
              this.session.lastCompactionError,
              '上下文可能已超过阈值；可尝试手动 /compact 或检查模型配置。'
            ]
          }
          this.emit()
        }
      }
    } catch (error) {
      this.overlay = {
        title: '运行出错',
        lines: [error instanceof Error ? error.message : String(error)]
      }
      this.emit()
    }
  }

  /** Esc / Ctrl+C（运行中）：若弹窗开着先关弹窗，否则中断当前模型流与子进程。 */
  abort(): void {
    if (this.closed) return
    if (this.confirmRequest) {
      this.session.abort()
      return
    }
    if (this.compacting) {
      this.session.abort()
      return
    }
    if (this.overlay) {
      this.overlay = null
      this.emit()
      return
    }
    this.session.abort()
  }

  toggleThinking(): void {
    const next: Record<ThinkingMode, ThinkingMode> = {
      auto: 'expand',
      expand: 'hide',
      hide: 'auto'
    }
    this.thinkingMode = next[this.thinkingMode]
    this.emit()
  }

  refreshExtensions(): void {
    this.emit()
  }

  confirm(title: string, detail?: string): Promise<boolean> {
    if (this.closed) return Promise.resolve(false)
    if (this.confirmRequest) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      this.confirmRequest = {
        title,
        ...(detail !== undefined ? { detail } : {}),
        resolve
      }
      this.overlay = null
      this.emit()
    })
  }

  resolveConfirm(allow: boolean): void {
    const pending = this.confirmRequest
    if (!pending) return
    this.confirmRequest = null
    this.emit()
    pending.resolve(allow)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.resolveConfirm(false)
    this.unsubscribeSession()
    this.emit()
    this.options.onExit?.()
  }

  dispose(): void {
    this.closed = true
    const pending = this.confirmRequest
    this.confirmRequest = null
    pending?.resolve(false)
    this.unsubscribeAbort()
    this.unsubscribeSession()
    this.listeners.clear()
  }

  private async runCommand(raw: string): Promise<void> {
    const [cmd, ...rest] = raw.split(/\s+/)
    switch (cmd) {
      case '/exit':
      case '/quit':
        if (this.session.agent.state.isStreaming) {
          this.exitedAfterAbort = true
          this.session.abort()
          await Promise.race([
            this.session.waitForIdle().catch(() => {}),
            new Promise<void>((resolve) => setTimeout(resolve, 2000))
          ])
        }
        this.close()
        return
      case '/thinking':
        this.toggleThinking()
        return
      case '/new':
        if (this.session.agent.state.isStreaming) {
          this.overlay = {
            title: '无法新建会话',
            lines: ['当前正在运行，请先按 Esc 中断或等待完成。']
          }
          this.emit()
          return
        }
        try {
          this.session.startNewSession()
        } catch (error) {
          this.overlay = {
            title: '无法新建会话',
            lines: [error instanceof Error ? error.message : String(error)]
          }
          this.emit()
          return
        }
        this.entries = []
        this.currentGroup = null
        this.activeAssistantIndex = -1
        await this.options.extensionRunner?.emitSessionStart({
          sessionId: this.session.sessionManager.header.id
        })
        this.overlay = {
          title: '已开始新会话',
          lines: ['内存上下文已清空，后续消息将写入新的会话文件（旧会话文件保留）。']
        }
        this.emit()
        return
      case '/compact': {
        if (this.session.agent.state.isStreaming) {
          this.overlay = {
            title: '无法压缩',
            lines: ['当前正在运行，请先按 Esc 中断或等待完成。']
          }
          this.emit()
          return
        }
        if (this.compacting) {
          this.overlay = {
            title: '正在压缩上下文',
            lines: ['请等待当前压缩完成，或按 Esc 取消。']
          }
          this.emit()
          return
        }
        this.compacting = true
        this.isStreaming = true
        this.streamingLabel = '正在压缩上下文…'
        this.overlay = null
        this.emit()
        try {
          const result = await this.session.compact()
          this.overlay = {
            title: '上下文已压缩',
            lines: [
              `保留起点：${result.firstKeptEntryId ?? '仅摘要（全部压缩）'}`,
              `压缩前约 ${result.tokensBefore} tokens`,
              `摘要：${truncateDisplay(result.summary, 160)}`
            ]
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (message.includes('timed out')) {
            this.overlay = { title: '压缩超时', lines: [message] }
          } else if (message.includes('aborted')) {
            this.overlay = { title: '已取消压缩', lines: ['上下文未被修改。'] }
          } else {
            this.overlay = { title: '无法压缩', lines: [message] }
          }
        } finally {
          this.compacting = false
          this.isStreaming = false
          this.streamingLabel = undefined
        }
        this.emit()
        return
      }
      case '/fork': {
        if (this.session.agent.state.isStreaming) {
          this.overlay = {
            title: '无法 Fork',
            lines: ['当前正在运行，请先按 Esc 中断或等待完成。']
          }
          this.emit()
          return
        }
        try {
          const next = this.session.forkSession()
          this.currentGroup = null
          this.activeAssistantIndex = -1
          this.overlay = {
            title: '已 Fork 到新会话',
            lines: [`新会话文件：${next.getSessionFile() ?? '（内存会话，不落盘）'}`]
          }
        } catch (error) {
          this.overlay = {
            title: '无法 Fork',
            lines: [error instanceof Error ? error.message : String(error)]
          }
        }
        this.emit()
        return
      }
      case '/branch': {
        const targetId = rest[0]
        if (!targetId) {
          this.overlay = {
            title: '用法',
            lines: ['/branch <entryId> — entryId 可通过 /tree 查看（8 位 hex）']
          }
          this.emit()
          return
        }
        if (this.session.agent.state.isStreaming) {
          this.overlay = {
            title: '无法切换分支',
            lines: ['当前正在运行，请先按 Esc 中断或等待完成。']
          }
          this.emit()
          return
        }
        try {
          this.session.branchTo(targetId)
          this.entries = []
          this.currentGroup = null
          this.activeAssistantIndex = -1
          this.overlay = {
            title: `已切换到分支 ${targetId}`,
            lines: [
              '上下文已从该节点重建，后续消息将写入这条新分支（仅内存 leaf，退出重开会回到文件末尾）。'
            ]
          }
        } catch (error) {
          this.overlay = {
            title: '无法切换分支',
            lines: [error instanceof Error ? error.message : String(error)]
          }
        }
        this.emit()
        return
      }
      case '/tree': {
        const manager = this.session.sessionManager
        const entries = manager.getAllEntries()
        const branchIds = new Set(manager.getBranch().map((entry) => entry.id))
        this.overlay = {
          title: `会话树（${entries.length} 个 entry · ●=当前分支 · /branch <id> 切换）`,
          lines:
            entries.length === 0
              ? ['（暂无 entry）']
              : entries.map(
                  (entry) =>
                    `${branchIds.has(entry.id) ? '●' : '○'} ${entry.id} ${describeSessionEntry(entry)}`
                )
        }
        this.emit()
        return
      }
      case '/plugins':
        this.overlay = this.buildPluginsOverlay()
        this.emit()
        return
      case '/tools': {
        const lines = this.session.agent.state.tools.map((t) => {
          const label = t.label && t.label !== t.name ? ` [${t.label}]` : ''
          return `${t.name}${label} — ${t.description.split('\n')[0] ?? ''}`
        })
        const mcpLogs = this.options.mcpLogs?.() ?? []
        if (mcpLogs.length > 0) {
          lines.push('', 'MCP 日志（最近）:', ...mcpLogs.slice(-5))
        }
        this.overlay = {
          title: `当前可用工具（${this.session.agent.state.tools.length} 个，Esc 关闭）`,
          lines
        }
        this.emit()
        return
      }
      case '/help':
        this.overlay = {
          title: '可用命令（Esc 关闭弹窗）',
          lines: [
            '/thinking   切换思考显示：auto(边生成边看/完自动折叠) → expand(全展开) → hide(隐藏)',
            '/plugins    查看已加载扩展与它们注册的工具',
            '/tools      查看模型可调用的全部工具',
            '/new        开启新会话（清空上下文，旧会话文件保留）',
            '/compact    压缩当前上下文为摘要（失败不改变会话）',
            '/fork       复制当前分支到新会话文件并继续',
            '/branch <id> 切到历史节点继续（entryId 见 /tree）',
            '/tree       查看会话树与 entry id',
            '/skill:<name> [args] 加载 SKILL.md 全文作为消息发送',
            '/exit       退出交互模式（空闲时 Ctrl+C 也可退出；运行中会先中断）',
            '快捷键      Tab 切换思考模式；Esc 关弹窗或中断运行'
          ]
        }
        this.emit()
        return
      default:
        this.overlay = {
          title: `未知命令: ${cmd}`,
          lines: [`参数：${rest.join(' ') || '(无)'}`, '输入 /help 查看可用命令。']
        }
        this.emit()
    }
  }

  private buildPluginsOverlay(): OverlayViewModel {
    const runner = this.options.extensionRunner
    if (!runner || runner.getLoadedExtensions().length === 0) {
      return {
        title: '已加载扩展：0 个（Esc 关闭）',
        lines: ['可通过在 .kern/extensions/ 放扩展文件或用 --extension <路径> 加载扩展。']
      }
    }
    const list = runner.getLoadedExtensions()
    return {
      title: `已加载扩展（${list.length} 个，Esc 关闭）`,
      lines: list.map(
        (e, i) => `${i + 1}. ${e.name} [${e.source}] → 工具: ${e.toolNames.join(', ') || '无'}`
      )
    }
  }

  private buildFooter(): StatusFooterProps {
    const messages = this.session.messages as Message[]
    const totals = computeUsageTotals(messages)
    const ctx = computeContextUsage(messages, this.session.model.contextWindow)
    let cacheHitRate: number | null = null
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m && m.role === 'assistant' && m.stopReason !== 'error' && m.stopReason !== 'aborted') {
        cacheHitRate = computeCacheHitRate(m.usage)
        break
      }
    }
    const runner = this.options.extensionRunner
    const footer: StatusFooterProps = {
      modelId: this.session.model.id,
      inputTokens: totals.input,
      outputTokens: totals.output,
      cacheReadTokens: totals.cacheRead,
      cacheHitRate,
      contextPercent: ctx.percent,
      contextWindow: Math.max(1, Math.round(this.session.model.contextWindow / 1000)),
      cwdLabel: this.options.cwdLabel,
      extensionStatuses: runner ? runner.getStatuses() : [],
      extensionCount: runner ? runner.getLoadedExtensions().length : 0
    }
    if (this.options.gitBranch !== undefined) footer.gitBranch = this.options.gitBranch
    if (this.options.reasoningEffort !== undefined) {
      footer.reasoningEffort = this.options.reasoningEffort
    }
    return footer
  }

  private handleEvent(event: AgentEvent): void {
    if (this.closed) return
    switch (event.type) {
      case 'agent_start':
        this.isStreaming = true
        this.emit()
        return
      case 'agent_end':
        this.isStreaming = false
        this.streamingLabel = undefined
        this.currentGroup = null
        this.emit()
        return
      case 'message_start': {
        if (event.message.role === 'user') {
          const content = event.message.content
          const text =
            typeof content === 'string'
              ? content
              : content.map((b) => ('text' in b ? b.text : '')).join('\n')
          this.entries = [...this.entries, { key: `u-${++this.entrySeq}`, role: 'user', text }]
          this.emit()
          return
        }
        if (event.message.role === 'assistant') {
          this.currentGroup = applyAgentEvent(createChatViewState(), event)
          this.activeAssistantIndex = this.entries.length
          this.streamingLabel = '正在生成…'
          this.entries = [
            ...this.entries,
            { key: `a-${++this.entrySeq}`, role: 'assistant', blocks: this.currentGroup.blocks }
          ]
          this.emit()
        }
        return
      }
      case 'message_update':
      case 'tool_execution_start':
      case 'tool_execution_end':
        this.applyGroupEvent(event)
        return
      case 'message_end': {
        const message = event.message
        if (
          message.role === 'assistant' &&
          (message.stopReason === 'error' || message.stopReason === 'aborted')
        ) {
          this.applyAssistantTerminalEvent(event)
          return
        }
        this.applyGroupEvent(event)
        return
      }
      default:
        return
    }
  }

  private applyAssistantTerminalEvent(event: Extract<AgentEvent, { type: 'message_end' }>): void {
    const message = event.message
    if (message.role !== 'assistant') return

    const targetIndex = this.activeAssistantIndex
    const target = this.entries[targetIndex]
    if (this.currentGroup && target && target.role === 'assistant') {
      this.currentGroup = applyAgentEvent(this.currentGroup, event)
      if (this.currentGroup.blocks.length === 0) {
        this.entries = this.entries.filter((_, index) => index !== targetIndex)
        this.currentGroup = null
        this.activeAssistantIndex = -1
      } else {
        const updatedEntry = { ...target, blocks: this.currentGroup.blocks }
        this.entries = [
          ...this.entries.slice(0, targetIndex),
          updatedEntry,
          ...this.entries.slice(targetIndex + 1)
        ]
      }
    }

    if (message.stopReason === 'error') {
      const model = this.session.model
      const baseUrl = model.baseUrl || '未配置'
      this.overlay = {
        title: `模型请求失败 · ${model.id}`,
        lines: [
          message.errorMessage ?? '模型返回了未知错误',
          `模型：${model.id} · 端点：${baseUrl}`,
          '请检查网络连接、API Key，或确认本地模型服务是否已启动。'
        ]
      }
    }
    this.emit()
  }

  private applyGroupEvent(
    event: Extract<
      AgentEvent,
      { type: 'message_update' | 'message_end' | 'tool_execution_start' | 'tool_execution_end' }
    >
  ): void {
    const targetIndex = this.activeAssistantIndex
    const target = this.entries[targetIndex]
    if (!this.currentGroup || !target || target.role !== 'assistant') return
    this.currentGroup = applyAgentEvent(this.currentGroup, event)
    const updatedEntry = { ...target, blocks: this.currentGroup.blocks }
    this.entries = [
      ...this.entries.slice(0, targetIndex),
      updatedEntry,
      ...this.entries.slice(targetIndex + 1)
    ]

    if (event.type === 'message_update') {
      const inner = event.assistantMessageEvent
      if (inner.type === 'thinking_delta') this.streamingLabel = '正在思考…'
      else if (inner.type === 'text_delta') this.streamingLabel = '正在回答…'
    } else if (event.type === 'message_end') {
      this.streamingLabel = '正在整理回合…'
    } else if (event.type === 'tool_execution_start') {
      this.streamingLabel = `正在执行 ${event.toolName}…`
    } else if (event.type === 'tool_execution_end') {
      this.streamingLabel = '继续处理…'
    }
    this.emit()
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }
}

function truncateDisplay(text: string, maxChars: number): string {
  const single = text.replace(/\s+/g, ' ').trim()
  if (single.length <= maxChars) return single
  return `${single.slice(0, maxChars)}…`
}

function messageTextOf(content: string | Array<{ type: string; text?: string }>): string {
  if (typeof content === 'string') return content
  return content
    .map((block) => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join(' ')
}

function describeMessage(message: AgentMessage): string {
  switch (message.role) {
    case 'user':
      return `user: ${truncateDisplay(messageTextOf(message.content), 60)}`
    case 'assistant': {
      const text = message.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join(' ')
      const tools = message.content
        .filter((block) => block.type === 'toolCall')
        .map((block) => (block.type === 'toolCall' ? block.name : ''))
      if (text.trim() !== '') return `assistant: ${truncateDisplay(text, 60)}`
      if (tools.length > 0) return `assistant: 工具调用 ${tools.join(', ')}`
      return `assistant: (${message.stopReason})`
    }
    case 'toolResult':
      return `toolResult(${message.toolName}${message.isError ? ' 错误' : ''}): ${truncateDisplay(
        messageTextOf(message.content),
        60
      )}`
    case 'system':
      return `system: ${truncateDisplay(message.content, 60)}`
    default:
      return String((message as { role?: unknown }).role ?? 'message')
  }
}

function describeSessionEntry(entry: SessionEntry): string {
  switch (entry.type) {
    case 'message':
      return describeMessage(entry.message)
    case 'compaction':
      return `compaction(保留起点 ${entry.firstKeptEntryId ?? '无'}, 约 ${entry.tokensBefore} tokens): ${truncateDisplay(entry.summary, 60)}`
    case 'custom':
      return `custom(${entry.customType})`
    case 'unknown':
      return `unknown(${entry.originalType})`
    default:
      return entry.type
  }
}

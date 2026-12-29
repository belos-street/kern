/**
 * InteractiveController：纯 TypeScript 交互控制器（不 import React / Ink，方便用 faux Provider 做单元测试）。
 * 负责把 Agent 事件流转成视图状态、处理斜杠命令、steer 插话、思考折叠模式与状态栏数据。
 */

import type { Message, ReasoningEffort } from '@kern/ai'
import type { AgentEvent } from '@kern/agent'
import type { ChatEntry, OverlayViewModel, StatusFooterProps, ThinkingMode } from '@kern/tui'
import type { AgentSession } from '../agent-session.ts'
import type { ExtensionRunner } from '../extensions/runner.ts'
import { applyAgentEvent, createChatViewState, type ChatViewState } from './adapter.ts'
import { computeCacheHitRate, computeContextUsage, computeUsageTotals } from './stats-provider.ts'

export interface InteractiveViewState {
  entries: ChatEntry[]
  thinkingMode: ThinkingMode
  isStreaming: boolean
  streamingLabel?: string
  overlay: OverlayViewModel | null
  history: string[]
  footer: StatusFooterProps
}

export interface InteractiveControllerOptions {
  cwdLabel: string
  gitBranch?: string
  reasoningEffort?: ReasoningEffort
  extensionRunner?: ExtensionRunner | null
  onExit?: () => void
}

export class InteractiveController {
  private entries: ChatEntry[] = []
  private history: string[] = []
  private thinkingMode: ThinkingMode = 'auto'
  private isStreaming = false
  private streamingLabel: string | undefined
  private overlay: OverlayViewModel | null = null
  private closed = false
  private entrySeq = 0
  private currentGroup: ChatViewState | null = null
  private activeAssistantIndex = -1
  private readonly listeners = new Set<() => void>()
  private readonly unsubscribeSession: () => void

  constructor(
    private readonly session: AgentSession,
    private readonly options: InteractiveControllerOptions
  ) {
    this.unsubscribeSession = session.subscribe((event) => {
      this.handleEvent(event)
    })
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
      history: this.history,
      footer: this.buildFooter()
    }
  }

  async submit(rawText: string): Promise<void> {
    if (this.closed) return
    const text = rawText.trim()
    if (!text) return

    if (text.startsWith('/')) {
      this.runCommand(text)
      return
    }

    this.overlay = null
    if (this.history.at(-1) !== text) this.history = [...this.history, text]
    this.emit()

    try {
      if (this.session.agent.state.isStreaming) {
        this.session.agent.steer({
          role: 'user',
          content: [{ type: 'text', text }],
          timestamp: Date.now()
        })
      } else {
        await this.session.prompt(text)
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

  close(): void {
    if (this.closed) return
    this.closed = true
    this.unsubscribeSession()
    this.emit()
    this.options.onExit?.()
  }

  dispose(): void {
    this.closed = true
    this.unsubscribeSession()
    this.listeners.clear()
  }

  private runCommand(raw: string): void {
    const [cmd, ...rest] = raw.split(/\s+/)
    switch (cmd) {
      case '/exit':
      case '/quit':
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
        this.overlay = {
          title: '已开始新会话',
          lines: ['内存上下文已清空，后续消息将写入新的会话文件（旧会话文件保留）。']
        }
        this.emit()
        return
      case '/plugins':
        this.overlay = this.buildPluginsOverlay()
        this.emit()
        return
      case '/tools':
        this.overlay = {
          title: `当前可用工具（${this.session.agent.state.tools.length} 个，Esc 关闭）`,
          lines: this.session.agent.state.tools.map(
            (t) => `${t.name} — ${t.description.split('\n')[0] ?? ''}`
          )
        }
        this.emit()
        return
      case '/help':
        this.overlay = {
          title: '可用命令（Esc 关闭弹窗）',
          lines: [
            '/thinking   切换思考显示：auto(边生成边看/完自动折叠) → expand(全展开) → hide(隐藏)',
            '/plugins    查看已加载扩展与它们注册的工具',
            '/tools      查看模型可调用的全部工具',
            '/new        开启新会话（清空上下文，旧会话文件保留）',
            '/exit       退出交互模式（空闲时 Ctrl+C 也可退出）',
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

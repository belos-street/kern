import type { Message, Usage } from '@kern/ai'

/** 把 token 数格式化成人类可读的短字符串（如 2100 -> "2.1k"）。 */
export function formatTokens(count: number): string {
  if (count < 1000) return String(Math.round(count))
  if (count < 10000) return (count / 1000).toFixed(1) + 'k'
  if (count < 1000000) return Math.round(count / 1000) + 'k'
  return (count / 1000000).toFixed(1) + 'M'
}

/** 计算缓存命中率（cacheRead 占输入侧总量的百分比）；上游未上报缓存统计时返回 null。 */
export function computeCacheHitRate(usage: Usage): number | null {
  const d = usage.input + usage.cacheRead + usage.cacheWrite
  if (d <= 0 || (usage.cacheRead === 0 && usage.cacheWrite === 0)) return null
  return (usage.cacheRead / d) * 100
}

export interface UsageTotals {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

/** 只累加 assistant 消息的 usage 四个字段，忽略其他 role 和缺省 usage。 */
export function computeUsageTotals(messages: Message[]): UsageTotals {
  const totals: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    totals.input += message.usage.input
    totals.output += message.usage.output
    totals.cacheRead += message.usage.cacheRead
    totals.cacheWrite += message.usage.cacheWrite
  }
  return totals
}

export interface ContextUsageStats {
  usedTokens: number
  contextWindow: number
  percent: number | null
}

/** 以最后一条有效（非 error / aborted）assistant 消息的输入侧 token 数作为上下文占用。 */
export function computeContextUsage(messages: Message[], contextWindow: number): ContextUsageStats {
  let usedTokens = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (
      message &&
      message.role === 'assistant' &&
      message.stopReason !== 'error' &&
      message.stopReason !== 'aborted'
    ) {
      usedTokens = message.usage.input + message.usage.cacheRead + message.usage.cacheWrite
      break
    }
  }
  return {
    usedTokens,
    contextWindow,
    percent: contextWindow > 0 ? (usedTokens / contextWindow) * 100 : null
  }
}

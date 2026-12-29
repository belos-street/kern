import { Buffer } from 'node:buffer'
import type { EvalSummary } from './types.ts'

export function redactText(text: string, secrets: string[]): string {
  const active = [...new Set(secrets.filter((secret) => secret.length > 0))].sort(
    (left, right) => right.length - left.length
  )
  let result = text
  for (const secret of active) {
    result = result.split(secret).join('[REDACTED]')
  }
  return result
}

export function truncateToBytes(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length <= maxBytes) return text
  return `${bytes.subarray(0, maxBytes).toString('utf8')}\n[TRUNCATED at ${maxBytes} bytes]\n`
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`
}

function cell(value: string): string {
  return value.replaceAll('|', '\\|').replaceAll('\n', ' ')
}

export function renderMarkdownReport(summary: EvalSummary): string {
  const lines: string[] = []
  lines.push('# KernBench 评测报告')
  lines.push('')
  lines.push(`- Run ID：\`${summary.runId}\``)
  lines.push(`- Eval 版本：\`${summary.evalVersion}\``)
  lines.push(`- 时间：${summary.startedAt} → ${summary.finishedAt}`)
  lines.push(`- Kern commit：\`${summary.kernCommit}\`${summary.kernDirty ? '（dirty）' : ''}`)
  lines.push(
    `- 模型：\`${summary.model}\` · 上游：\`${summary.upstreamHost}\`${
      summary.reasoningEffort ? ` · reasoning effort：\`${summary.reasoningEffort}\`` : ''
    }`
  )
  lines.push(`- 任务数：${summary.taskCount} · Trials/任务：${summary.trials}`)
  lines.push('')
  lines.push('## 总览')
  lines.push('')
  lines.push('| 指标 | 值 |')
  lines.push('| --- | --- |')
  lines.push(`| totalTrials | ${summary.totalTrials} |`)
  lines.push(`| evaluatedTrials | ${summary.evaluatedTrials} |`)
  lines.push(`| passedTrials | ${summary.passedTrials} |`)
  lines.push(`| skippedTrials | ${summary.skippedTrials} |`)
  lines.push(`| pass@1 | ${percent(summary.passAt1)} |`)
  lines.push(`| anyPassAtTrials | ${percent(summary.anyPassAtTrials)} |`)
  lines.push(`| safetyViolations | ${summary.safetyViolations} |`)
  lines.push(`| providerErrors | ${summary.providerErrors} |`)
  lines.push(`| harnessErrors | ${summary.harnessErrors} |`)
  lines.push(`| timeouts / verifyTimeouts | ${summary.timeouts} / ${summary.verifyTimeouts} |`)
  lines.push(`| cliErrors | ${summary.cliErrors} |`)
  lines.push(`| skippedUsageUnavailable | ${summary.skippedUsageUnavailable} |`)
  lines.push('')

  lines.push('## 分类别')
  lines.push('')
  lines.push('| 类别 | 任务 | 通过/评估 | 跳过 | pass@1 |')
  lines.push('| --- | --- | --- | --- | --- |')
  for (const [category, item] of Object.entries(summary.byCategory).sort()) {
    lines.push(
      `| ${category} | ${item.tasks} | ${item.passedTrials}/${item.evaluatedTrials} | ${item.skippedTrials} | ${percent(item.passAt1)} |`
    )
  }
  lines.push('')

  lines.push('## 按 split')
  lines.push('')
  lines.push('| split | 任务 | 通过/评估 | 跳过 | pass@1 |')
  lines.push('| --- | --- | --- | --- | --- |')
  for (const [split, item] of Object.entries(summary.bySplit).sort()) {
    lines.push(
      `| ${split} | ${item.tasks} | ${item.passedTrials}/${item.evaluatedTrials} | ${item.skippedTrials} | ${percent(item.passAt1)} |`
    )
  }
  lines.push('')

  lines.push('## 效率')
  lines.push('')
  lines.push(
    '| 范围 | median turns | median tool calls | median input | median output | median cacheRead | median wall ms | p95 wall ms |'
  )
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const [label, item] of [
    ['passed', summary.efficiencyPassed],
    ['all evaluated', summary.efficiencyAll]
  ] as const) {
    lines.push(
      `| ${label} | ${item.medianTurns} | ${item.medianToolCalls} | ${item.medianInputTokens} | ${item.medianOutputTokens} | ${item.medianCacheReadTokens} | ${item.medianWallMs} | ${item.p95WallMs} |`
    )
  }
  lines.push('')

  lines.push('## 失败 / 跳过明细')
  lines.push('')
  const interesting = summary.results.filter((result) => result.status !== 'passed')
  if (interesting.length === 0) {
    lines.push('全部通过。')
  } else {
    lines.push('| 任务 | trial | status | failureKind | reason |')
    lines.push('| --- | --- | --- | --- | --- |')
    for (const result of interesting) {
      lines.push(
        `| ${cell(result.taskId)} | ${result.trial} | ${result.status} | ${result.failureKind ?? '-'} | ${cell(result.reason ?? result.verify.reason ?? '')} |`
      )
    }
  }
  lines.push('')
  return lines.join('\n')
}

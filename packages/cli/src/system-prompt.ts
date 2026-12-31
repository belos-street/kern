/**
 * 系统提示词构造：基础规则 + 工具清单 + 工作目录 + 项目指令文件（AGENTS.md）。
 * 对齐 PI 的 system-prompt.ts 最小切片。
 */

import { readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { AgentTool } from '@kern/agent'

export interface SystemPromptOptions {
  cwd: string
  tools: AgentTool[]
  /** 上下文文件，默认读取 cwd/AGENTS.md。 */
  contextFiles?: Array<{ path: string; content: string }>
  /** 额外追加的说明区段（扩展追加 prompt、Skills 清单、todo 等）。 */
  extraSections?: string[]
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

export function loadContextFiles(cwd: string): Array<{ path: string; content: string }> {
  const files: Array<{ path: string; content: string }> = []
  let current = resolve(cwd)
  while (true) {
    const path = join(current, 'AGENTS.md')
    if (isFile(path)) {
      const content = readFileSync(path, 'utf8').trim()
      if (content !== '') files.push({ path, content })
    }
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return files.reverse()
}

function buildRules(toolNames: Set<string>): string[] {
  const rules: string[] = []
  if (toolNames.has('read'))
    rules.push('Read files before editing them; do not guess file contents')
  if (toolNames.has('edit') || toolNames.has('write')) {
    rules.push('Use edit for targeted changes and write only for new files or full rewrites')
    rules.push(
      'Match neighboring file style exactly: check formatter config (e.g. trailing commas, semicolons) and import extension conventions'
    )
  }
  if (toolNames.has('bash')) {
    rules.push('Use bash to run commands and tests')
    rules.push(
      'Before finishing code changes, run the formatter, format check, lint, typecheck and tests (e.g. the project check script), not only your new test file'
    )
  }
  rules.push('Be concise in your responses')
  rules.push('Show file paths clearly when working with files')
  rules.push('Do not claim a command or test passed unless you actually ran it')
  return rules
}

export function buildSystemPrompt(options: SystemPromptOptions): string {
  const contextFiles = options.contextFiles ?? loadContextFiles(options.cwd)
  const toolNames = new Set(options.tools.map((tool) => tool.name))
  const sections: string[] = [
    [
      'You are an expert coding assistant operating inside a project directory.',
      '',
      'Rules:',
      ...buildRules(toolNames).map((rule) => `- ${rule}`)
    ].join('\n')
  ]

  if (options.tools.length > 0) {
    const lines = options.tools.map((tool) => `- ${tool.name}: ${tool.description.split('\n')[0]}`)
    sections.push(`Available tools:\n${lines.join('\n')}`)
  }

  sections.push(`<cwd>${options.cwd}</cwd>`)

  if (contextFiles.length > 0) {
    const rendered = contextFiles
      .map(
        (file) =>
          `<project_instructions path="${file.path}">\n${file.content}\n</project_instructions>`
      )
      .join('\n\n')
    sections.push(`Project-specific instructions and guidelines:\n${rendered}`)
  }

  for (const extra of options.extraSections ?? []) {
    const trimmed = extra.trim()
    if (trimmed !== '') sections.push(trimmed)
  }

  return sections.join('\n\n')
}

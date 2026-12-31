/**
 * Skill 文档与 /skill: 命令的纯函数工具（零依赖）：
 * frontmatter 解析、技能索引渲染、命令展开。
 */

export interface SkillFrontmatter {
  name?: string
  description?: string
}

export interface ParsedSkillDocument {
  frontmatter: SkillFrontmatter
  body: string
}

export interface SkillIndexEntry {
  name: string
  description: string
  path: string
}

export interface SkillEntry extends SkillIndexEntry {
  body?: string
}

export type SkillCommandResult =
  | { matched: false }
  | { matched: true; text?: string; error?: string }

const FRONTMATTER_FENCE = '---'

function unquote(value: string): string {
  const isDoubleQuoted = value.startsWith('"') && value.endsWith('"') && value.length >= 2
  const isSingleQuoted = value.startsWith("'") && value.endsWith("'") && value.length >= 2
  if (isDoubleQuoted || isSingleQuoted) return value.slice(1, -1)
  return value
}

function parseFrontmatterLines(
  lines: string[],
  start: number,
  end: number,
  frontmatter: SkillFrontmatter
): void {
  let index = start
  while (index < end) {
    const line = lines[index] ?? ''
    const colon = line.indexOf(':')
    if (colon <= 0) {
      index += 1
      continue
    }
    const key = line.slice(0, colon).trim()
    const rawValue = line.slice(colon + 1).trim()
    index += 1
    let value = rawValue
    if (rawValue === '>' || rawValue === '>-' || rawValue === '|' || rawValue === '|-') {
      const mode = rawValue[0]
      const collected: string[] = []
      while (index < end) {
        const next = lines[index] ?? ''
        if (next.trim() !== '' && !/^\s/.test(next)) break
        if (next.trim() !== '') collected.push(next.trim())
        index += 1
      }
      value = mode === '>' ? collected.join(' ') : collected.join('\n')
    } else {
      value = unquote(value)
    }
    if (key === 'name') frontmatter.name = value
    else if (key === 'description') frontmatter.description = value
  }
}

export function parseSkillDocument(content: string): ParsedSkillDocument {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const first = lines[0]

  if (first === undefined || first.trim() !== FRONTMATTER_FENCE) {
    return { frontmatter: {}, body: content.replace(/\r\n/g, '\n').trim() }
  }

  let closingIndex = -1
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (line !== undefined && line.trim() === FRONTMATTER_FENCE) {
      closingIndex = i
      break
    }
  }

  if (closingIndex === -1) {
    return { frontmatter: {}, body: lines.join('\n').trim() }
  }

  const frontmatter: SkillFrontmatter = {}
  parseFrontmatterLines(lines, 1, closingIndex, frontmatter)

  return {
    frontmatter,
    body: lines
      .slice(closingIndex + 1)
      .join('\n')
      .trim()
  }
}

export function renderSkillIndex(skills: SkillIndexEntry[]): string {
  if (skills.length === 0) return ''
  const lines = ['Available skills (read the SKILL.md file when needed):']
  for (const skill of skills) {
    lines.push(`- ${skill.name}: ${skill.description} (${skill.path})`)
  }
  return lines.join('\n')
}

export function expandSkillCommand(input: string, skills: SkillEntry[]): SkillCommandResult {
  const trimmed = input.trim()
  const prefix = '/skill:'
  if (!trimmed.startsWith(prefix)) return { matched: false }

  const rest = trimmed.slice(prefix.length)
  const match = /^(\S+)\s*([\s\S]*)$/.exec(rest)
  const name = match?.[1]
  if (name === undefined) {
    return { matched: true, error: 'Missing skill name after /skill:' }
  }

  const args = (match?.[2] ?? '').trim()
  const skill = skills.find((entry) => entry.name === name)
  if (!skill) return { matched: true, error: `Unknown skill: ${name}` }

  const body = (skill.body ?? '').trim()
  if (!body) return { matched: false }

  if (!args) return { matched: true, text: body }
  return { matched: true, text: `${body}\n\nUser args: ${args}` }
}

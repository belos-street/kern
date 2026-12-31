import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parseSkillDocument, type SkillEntry, type SkillIndexEntry } from './skills-format.ts'

export interface SkillInfo extends SkillEntry {
  description: string
  path: string
  body: string
}

export interface DiscoverSkillsOptions {
  warn?: (message: string) => void
}

const SKILL_DIRS = [
  ['.kern', 'skills'],
  ['.agents', 'skills']
] as const

export function discoverSkills(cwd: string, options: DiscoverSkillsOptions = {}): SkillInfo[] {
  const found: SkillInfo[] = []
  const seen = new Set<string>()
  for (const parts of SKILL_DIRS) {
    const root = join(cwd, ...parts)
    if (!existsSync(root) || !statSync(root).isDirectory()) continue
    for (const entryName of readdirSync(root).sort()) {
      const skillDir = join(root, entryName)
      let isDirectory = false
      try {
        isDirectory = statSync(skillDir).isDirectory()
      } catch {
        options.warn?.(`Warning: 跳过无法读取的技能目录 ${skillDir}`)
        continue
      }
      if (!isDirectory) continue
      const skillPath = join(skillDir, 'SKILL.md')
      try {
        if (!existsSync(skillPath) || !statSync(skillPath).isFile()) continue
      } catch {
        options.warn?.(`Warning: 跳过无法读取的技能文件 ${skillPath}`)
        continue
      }
      let content: string
      try {
        content = readFileSync(skillPath, 'utf8')
      } catch (error) {
        options.warn?.(
          `Warning: 读取技能失败 ${skillPath}: ${error instanceof Error ? error.message : String(error)}`
        )
        continue
      }
      const parsed = parseSkillDocument(content)
      const name = parsed.frontmatter.name?.trim() ?? ''
      const description = parsed.frontmatter.description?.trim() ?? ''
      if (name === '' || description === '' || parsed.body === '') {
        options.warn?.(`Warning: 跳过无效技能 ${skillPath}: 需要 name / description / 正文`)
        continue
      }
      if (seen.has(name)) continue
      seen.add(name)
      found.push({ name, description, path: skillPath, body: parsed.body })
    }
  }
  return found.sort((left, right) => left.name.localeCompare(right.name))
}

export function skillIndexEntries(skills: SkillInfo[]): SkillIndexEntry[] {
  return skills.map((skill) => ({
    name: skill.name,
    description: skill.description,
    path: skill.path
  }))
}

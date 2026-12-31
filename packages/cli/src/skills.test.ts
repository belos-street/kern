import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverSkills, skillIndexEntries } from './skills.ts'
import { expandSkillCommand, renderSkillIndex } from './skills-format.ts'

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kern-skills-test-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('discoverSkills', () => {
  test('loads .kern and .agents skills, deduplicates with .kern priority and skips invalid', () => {
    const cwd = tempDir()
    const kernSkill = join(cwd, '.kern/skills/review')
    const agentsSkill = join(cwd, '.agents/skills/docs')
    const duplicate = join(cwd, '.agents/skills/review')
    const invalid = join(cwd, '.kern/skills/broken')
    mkdirSync(kernSkill, { recursive: true })
    mkdirSync(agentsSkill, { recursive: true })
    mkdirSync(duplicate, { recursive: true })
    mkdirSync(invalid, { recursive: true })
    writeFileSync(
      join(kernSkill, 'SKILL.md'),
      '---\nname: review\ndescription: Review from kern\n---\n# Review body'
    )
    writeFileSync(
      join(agentsSkill, 'SKILL.md'),
      '---\nname: docs\ndescription: Write docs\n---\n# Docs body'
    )
    writeFileSync(
      join(duplicate, 'SKILL.md'),
      '---\nname: review\ndescription: Review from agents\n---\n# Duplicate body'
    )
    writeFileSync(join(invalid, 'SKILL.md'), '---\ndescription: missing name\n---\nBody')

    const warnings: string[] = []
    const skills = discoverSkills(cwd, { warn: (message) => warnings.push(message) })
    expect(skills.map((skill) => skill.name)).toEqual(['docs', 'review'])
    expect(skills.find((skill) => skill.name === 'review')?.description).toBe('Review from kern')
    expect(skills.find((skill) => skill.name === 'docs')?.body).toBe('# Docs body')
    expect(warnings.some((message) => message.includes('broken'))).toBe(true)
    const index = renderSkillIndex(skillIndexEntries(skills))
    expect(index).toContain('Available skills')
    expect(index).toContain(join(kernSkill, 'SKILL.md'))
    expect(expandSkillCommand('/skill:docs', skills)).toEqual({
      matched: true,
      text: '# Docs body'
    })
  })
})

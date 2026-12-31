import { describe, expect, test } from 'bun:test'
import { expandSkillCommand, parseSkillDocument, renderSkillIndex } from './skills-format.ts'

describe('parseSkillDocument', () => {
  test('parses name/description frontmatter and body', () => {
    const parsed = parseSkillDocument(
      '---\nname: review\ndescription: "Review code carefully"\n---\n\n# Review\nCheck tests.\n'
    )
    expect(parsed.frontmatter).toEqual({
      name: 'review',
      description: 'Review code carefully'
    })
    expect(parsed.body).toBe('# Review\nCheck tests.')
  })

  test('supports CRLF, single quotes and ignores unknown keys', () => {
    const parsed = parseSkillDocument(
      "---\r\nname: 'demo'\r\ndescription: Demo skill\r\nowner: me\r\n---\r\nBody line"
    )
    expect(parsed.frontmatter).toEqual({ name: 'demo', description: 'Demo skill' })
    expect(parsed.body).toBe('Body line')
  })

  test('returns empty frontmatter and trimmed body when frontmatter is absent or unclosed', () => {
    expect(parseSkillDocument('just body\n')).toEqual({
      frontmatter: {},
      body: 'just body'
    })
    expect(parseSkillDocument('---\nname: broken\nbody')).toEqual({
      frontmatter: {},
      body: '---\nname: broken\nbody'
    })
  })

  test('parses folded and literal frontmatter scalars', () => {
    const folded = parseSkillDocument(
      '---\nname: multi\ndescription: >\n  first line\n  second line\n---\nBody'
    )
    expect(folded.frontmatter.description).toBe('first line second line')
    const literal = parseSkillDocument(
      '---\nname: lit\ndescription: |\n  line a\n  line b\n---\nBody'
    )
    expect(literal.frontmatter.description).toBe('line a\nline b')
  })

  test('keeps colons inside values and strips only outer quotes', () => {
    const parsed = parseSkillDocument('---\nname: a\ndescription: Use http://x:y\n---\nB')
    expect(parsed.frontmatter.description).toBe('Use http://x:y')
  })
})

describe('renderSkillIndex', () => {
  test('returns empty string when no skills', () => {
    expect(renderSkillIndex([])).toBe('')
  })

  test('renders deterministic list with path', () => {
    const text = renderSkillIndex([
      { name: 'review', description: 'Review code', path: '/repo/.kern/skills/review/SKILL.md' },
      { name: 'docs', description: 'Write docs', path: '/repo/.agents/skills/docs/SKILL.md' }
    ])
    expect(text).toBe(
      [
        'Available skills (read the SKILL.md file when needed):',
        '- review: Review code (/repo/.kern/skills/review/SKILL.md)',
        '- docs: Write docs (/repo/.agents/skills/docs/SKILL.md)'
      ].join('\n')
    )
  })
})

describe('expandSkillCommand', () => {
  const skills = [
    { name: 'review', description: 'Review code', path: '/p', body: '# Review\nCheck.' },
    { name: 'empty', description: 'Empty', path: '/e' }
  ]

  test('returns matched false for non skill input', () => {
    expect(expandSkillCommand('hello', skills)).toEqual({ matched: false })
    expect(expandSkillCommand('  /help', skills)).toEqual({ matched: false })
  })

  test('expands skill body with and without args', () => {
    expect(expandSkillCommand('/skill:review', skills)).toEqual({
      matched: true,
      text: '# Review\nCheck.'
    })
    expect(expandSkillCommand('  /skill:review   src/a.ts src/b.ts  ', skills)).toEqual({
      matched: true,
      text: '# Review\nCheck.\n\nUser args: src/a.ts src/b.ts'
    })
    expect(expandSkillCommand('/skill:empty', skills)).toEqual({ matched: false })
  })

  test('reports missing name and unknown skill errors', () => {
    expect(expandSkillCommand('/skill:', skills)).toEqual({
      matched: true,
      error: 'Missing skill name after /skill:'
    })
    expect(expandSkillCommand('/skill:missing', skills)).toEqual({
      matched: true,
      error: 'Unknown skill: missing'
    })
  })
})

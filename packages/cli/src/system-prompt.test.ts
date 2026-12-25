import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBashTool } from './tools/bash.ts'
import { createReadTool } from './tools/read.ts'
import { createWriteTool } from './tools/write.ts'
import { buildSystemPrompt, loadContextFiles } from './system-prompt.ts'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kern-prompt-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('loadContextFiles', () => {
  test('loads AGENTS.md from the working directory when present', () => {
    const cwd = makeTempDir()
    expect(loadContextFiles(cwd)).toEqual([])

    writeFileSync(join(cwd, 'AGENTS.md'), '  Use tabs for indentation.\n', 'utf8')
    expect(loadContextFiles(cwd)).toEqual([
      { path: join(cwd, 'AGENTS.md'), content: 'Use tabs for indentation.' }
    ])
  })
})

describe('buildSystemPrompt', () => {
  test('includes tool rules, tool list, cwd and project instructions', () => {
    const cwd = makeTempDir()
    writeFileSync(join(cwd, 'AGENTS.md'), 'Always run tests.', 'utf8')
    const tools = [createReadTool(cwd), createWriteTool(cwd), createBashTool(cwd)]

    const prompt = buildSystemPrompt({ cwd, tools })

    expect(prompt).toContain('You are an expert coding assistant')
    expect(prompt).toContain('- Read files before editing them')
    expect(prompt).toContain('- Use bash to run commands and tests')
    expect(prompt).toContain('- read: Read a UTF-8 text file with line numbers.')
    expect(prompt).toContain(`<cwd>${cwd}</cwd>`)
    expect(prompt).toContain('Always run tests.')
    expect(prompt).toContain('import extension conventions')
    expect(prompt).toContain('Before finishing code changes')
    expect(prompt).toContain(`<project_instructions path="${join(cwd, 'AGENTS.md')}">`)
  })

  test('omits tool rules and project instructions that do not apply', () => {
    const cwd = makeTempDir()

    const prompt = buildSystemPrompt({ cwd, tools: [] })

    expect(prompt).not.toContain('Available tools:')
    expect(prompt).not.toContain('Use bash')
    expect(prompt).not.toContain('import extension conventions')
    expect(prompt).not.toContain('Before finishing code changes')
    expect(prompt).not.toContain('Project-specific instructions')
    expect(prompt).toContain(`<cwd>${cwd}</cwd>`)
  })

  test('uses explicit contextFiles over discovered ones', () => {
    const cwd = makeTempDir()
    writeFileSync(join(cwd, 'AGENTS.md'), 'discovered instructions', 'utf8')

    const prompt = buildSystemPrompt({
      cwd,
      tools: [],
      contextFiles: [{ path: '/custom/RULES.md', content: 'explicit instructions' }]
    })

    expect(prompt).toContain('explicit instructions')
    expect(prompt).not.toContain('discovered instructions')
  })
})

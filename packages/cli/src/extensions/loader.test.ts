import { afterEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverExtensionFiles, loadExtensionRunner } from './loader.ts'

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kern-ext-loader-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('extension loader', () => {
  test('loads default factory from a TS file and exposes its tools and status', async () => {
    const dir = tempDir()
    const file = join(dir, 'my-ext.ts')
    writeFileSync(
      file,
      `export default function myExt(api) {
  api.setStatus('custom', 'custom-ready')
  api.registerTool({
    name: 'ping_ext',
    label: 'Ping',
    description: 'Ping from extension',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: 'pong-from-ext' }] })
  })
}
`
    )

    const runner = await loadExtensionRunner([file])
    expect(runner.getStatuses()).toEqual([{ key: 'custom', text: 'custom-ready' }])
    expect(runner.getTools().map((t) => t.name)).toEqual(['ping_ext'])
    expect(runner.getLoadedExtensions()[0]?.name).toBe('my-ext')

    const tool = runner.getTools()[0]!
    const result = await tool.execute('c1', {})
    expect(result.content[0]?.text).toBe('pong-from-ext')
  })

  test('rejects missing files or modules without a default function export', async () => {
    const dir = tempDir()
    const bad = join(dir, 'bad.ts')
    writeFileSync(bad, 'export const value = 42\n')

    await expect(loadExtensionRunner([join(dir, 'nope.ts')])).rejects.toThrow('扩展文件不存在')
    await expect(loadExtensionRunner([bad])).rejects.toThrow('扩展必须默认导出一个 factory')
  })

  test('discovers .ts/.js extensions in .kern/extensions and ignores test/non-ts files', () => {
    const cwd = tempDir()
    const extDir = join(cwd, '.kern', 'extensions')
    mkdirSync(extDir, { recursive: true })
    writeFileSync(join(extDir, 'b.ts'), '')
    writeFileSync(join(extDir, 'a.mjs'), '')
    writeFileSync(join(extDir, 'b.test.ts'), '')
    writeFileSync(join(extDir, 'readme.md'), '')

    const found = discoverExtensionFiles(cwd)
    expect(found.map((p) => p.split('/').at(-1))).toEqual(['a.mjs', 'b.ts'])
    expect(discoverExtensionFiles(join(cwd, 'empty'))).toEqual([])
  })
})

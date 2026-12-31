/**
 * 扩展文件发现与加载：把外部 TS/JS 模块的默认导出 factory 加载进 ExtensionRunner。
 * 加载器留在 cli 层，内核 agent / ai 完全不知道扩展存在。
 */

import { existsSync, readdirSync, statSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ExtensionRunner, type ExtensionFactory, type ExtensionRunnerOptions } from './runner.ts'

const EXTENSION_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs'])

/** 自动发现 <cwd>/.kern/extensions/ 下的扩展文件（忽略测试文件）。 */
export function discoverExtensionFiles(cwd: string): string[] {
  const dir = join(cwd, '.kern', 'extensions')
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return []
  return readdirSync(dir)
    .filter((name) => {
      if (name.includes('.test.') || !EXTENSION_EXTS.has(extname(name))) return false
      try {
        return statSync(join(dir, name)).isFile()
      } catch {
        return false
      }
    })
    .sort()
    .map((name) => join(dir, name))
}

/** 从文件路径列表加载扩展并返回 ExtensionRunner。 */
export async function loadExtensionRunner(
  filePaths: string[],
  options?: ExtensionRunnerOptions
): Promise<ExtensionRunner> {
  const runner = new ExtensionRunner(options)
  const inputs = []
  for (const rawPath of filePaths) {
    const fullPath = resolve(rawPath)
    if (!existsSync(fullPath)) {
      throw new Error(`扩展文件不存在: ${fullPath}`)
    }
    const mod = (await import(pathToFileURL(fullPath).href)) as {
      default?: unknown
      extension?: unknown
    }
    const factory = mod.default ?? mod.extension
    if (typeof factory !== 'function') {
      throw new Error(`扩展必须默认导出一个 factory(api) 函数: ${fullPath}`)
    }
    const name = basename(fullPath, extname(fullPath))
    inputs.push({ name, source: fullPath, factory: factory as ExtensionFactory })
  }
  await runner.load(inputs)
  return runner
}

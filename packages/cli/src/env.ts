/**
 * 极简 .env 加载器（零依赖）：解析 KEY=VALUE，支持引号、`export ` 前缀与行尾注释。
 * 契约：默认不覆盖已存在的环境变量（shell 环境变量优先级最高）。
 */

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

function parseEnvLine(line: string): [string, string] | undefined {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#')) return undefined
  const content = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed
  const eq = content.indexOf('=')
  if (eq <= 0) return undefined

  const key = content.slice(0, eq).trim()
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return undefined

  let value = content.slice(eq + 1).trim()
  const isDoubleQuoted = value.startsWith('"') && value.endsWith('"') && value.length >= 2
  const isSingleQuoted = value.startsWith("'") && value.endsWith("'") && value.length >= 2
  if (isDoubleQuoted || isSingleQuoted) {
    value = value.slice(1, -1)
  } else {
    const commentIndex = value.indexOf(' #')
    if (commentIndex !== -1) value = value.slice(0, commentIndex).trim()
  }
  return [key, value]
}

function applyEnvFile(file: string, override: boolean): void {
  if (!existsSync(file)) return
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const pair = parseEnvLine(line)
    if (!pair) continue
    const [key, value] = pair
    if (override || process.env[key] === undefined) {
      process.env[key] = value
    }
  }
}

export interface LoadEnvOptions {
  cwd?: string
  /** 仓库根目录，默认从 packages/cli/src 推导 */
  projectRoot?: string
  override?: boolean
}

/**
 * 按优先级从高到低加载（先写先赢，配合不覆盖策略）：
 * shell 环境 > cwd/.env.local > 项目根/.env.local > cwd/.env > 项目根/.env。
 * Bun 自动加载 cwd/.env 已写入的键也会被视为“已存在”而保留。
 */
export function loadEnvFiles(options: LoadEnvOptions = {}): void {
  if (process.env.KERN_DISABLE_ENV_FILES === '1') return
  const override = options.override ?? false
  const projectRoot = options.projectRoot ?? resolve(import.meta.dir, '../../..')
  const cwd = options.cwd ?? process.cwd()

  applyEnvFile(resolve(cwd, '.env.local'), override)
  applyEnvFile(resolve(projectRoot, '.env.local'), override)
  applyEnvFile(resolve(cwd, '.env'), override)
  applyEnvFile(resolve(projectRoot, '.env'), override)
}

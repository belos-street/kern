/**
 * 示例扩展：通过 before_tool_call 保护 .env / .env.* 文件，演示扩展 hooks 与工具拦截。
 * 说明：bash 的检查只是保守提示性拦截，不是安全边界；真正边界仍靠人工确认或外部沙箱。
 */

import { basename, isAbsolute, resolve } from 'node:path'
import type { ExtensionFactory } from '../../packages/cli/src/extensions/runner.ts'

function isProtectedEnvName(name: string): boolean {
  if (name === '.env.example') return false
  return name === '.env' || name.startsWith('.env.')
}

export function isProtectedEnvPath(cwd: string, filePath: string): boolean {
  const absolute = isAbsolute(filePath) ? filePath : resolve(cwd, filePath)
  return isProtectedEnvName(basename(absolute))
}

function commandMentionsProtectedEnv(command: string): boolean {
  for (const rawToken of command.split(/[\s;|&()<>'"]+/)) {
    const token = rawToken.trim()
    if (token === '') continue
    if (isProtectedEnvName(basename(token))) return true
  }
  return false
}

const protectEnv: ExtensionFactory = (api) => {
  api.on('before_tool_call', (input) => {
    if (input.toolName === 'write' || input.toolName === 'edit') {
      if (typeof input.args !== 'object' || input.args === null) return undefined
      const filePath = (input.args as { path?: unknown }).path
      if (typeof filePath !== 'string') return undefined
      if (isProtectedEnvPath(api.cwd, filePath)) {
        return {
          block: true,
          reason: `protect-env: 不允许修改环境变量文件 ${filePath}（.env.example 除外）`
        }
      }
      return undefined
    }
    if (input.toolName === 'bash') {
      if (typeof input.args !== 'object' || input.args === null) return undefined
      const command = (input.args as { command?: unknown }).command
      if (typeof command !== 'string') return undefined
      if (commandMentionsProtectedEnv(command)) {
        return {
          block: true,
          reason: 'protect-env: bash 命令涉及 .env 文件，已启发式拦截（仅为提示性规则，不是安全边界）'
        }
      }
    }
    return undefined
  })
}

export default protectEnv

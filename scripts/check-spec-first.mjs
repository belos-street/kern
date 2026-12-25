#!/usr/bin/env node
/**
 * spec-first 机器校验（源自 skill-kit ai-collab-system-bootstrap，适配 Kern monorepo）
 *
 * 触发条件：本次提交改动的 packages/ 非测试代码文件 >= 3，
 * 且提交信息不含 change-id（change/20261225-xxx 或 change-id: 20261225-xxx）→ 拦截。
 *
 * 逃生舱：git commit --no-verify。
 * 启用钩子：git config core.hooksPath .githooks
 */

import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const commitMsgFile = process.argv[2]
if (!commitMsgFile) process.exit(0)

const message = readFileSync(commitMsgFile, 'utf8')

if (/^merge |^revert /i.test(message)) process.exit(0)
if (/change(?:[-_ ]?id)?[\s:=/-]*\d{8}-[a-z0-9-]+/i.test(message)) process.exit(0)

const files = execSync('git diff --cached --name-only --diff-filter=ACM', {
  encoding: 'utf8'
})
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean)

const excludePatterns = [
  /^docs\//,
  /\.md$/,
  /\.test\.[jt]s$/,
  /\.spec\.[jt]s$/,
  /^(bun\.lock|package-lock\.json)$/,
  /^package\.json$/,
  /^\.github\//,
  /^\.agents\//,
  /^\.githooks\//
]

const codeFiles = files.filter(
  (file) => file.startsWith('packages/') && !excludePatterns.some((re) => re.test(file))
)

if (codeFiles.length >= 3) {
  console.error(
    `\n[spec-first 闸门] 本次提交改动 ${codeFiles.length} 个 packages/ 代码文件（已排除文档/测试），触发规范先行：`
  )
  console.error('  请先在 docs/changes/<change-id>/ 产出 proposal/design/tasks 并确认，或在提交信息中带 change-id。')
  console.error('  示例：feat(cli): 支持 xxx (change/20261225-xxx)')
  console.error('  知情跳过：git commit --no-verify\n')
  process.exit(1)
}

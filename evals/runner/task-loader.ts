import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import {
  CATEGORIES,
  DIFFICULTIES,
  MOCK_SCHEMA_VERSION,
  SPLITS,
  TASK_SCHEMA_VERSION,
  type Difficulty,
  type LoadedTask,
  type MockResponseSpec,
  type MockScenario,
  type MockToolCallSpec,
  type MockUsageSpec,
  type TaskCategory,
  type TaskManifest,
  type TaskStep
} from './types.ts'

export interface LoadTasksResult {
  tasks: LoadedTask[]
  errors: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function walkFiles(root: string, prefix = ''): string[] {
  const results: string[] = []
  if (!existsSync(root)) return results
  for (const name of readdirSync(root).sort()) {
    if (name === '.git') continue
    const fullPath = join(root, name)
    const relPath = prefix === '' ? name : `${prefix}/${name}`
    const stats = lstatSync(fullPath)
    if (stats.isSymbolicLink()) {
      results.push(relPath)
    } else if (stats.isDirectory()) {
      results.push(...walkFiles(fullPath, relPath))
    } else if (stats.isFile()) {
      results.push(relPath)
    }
  }
  return results
}

/** 计算任务 fixture（workspace + 可选 sandbox）的内容哈希，用于基线可复现性。 */
export function computeFixtureHash(taskDir: string): string {
  const hash = createHash('sha256')
  for (const [label, dir] of [
    ['workspace', join(taskDir, 'workspace')],
    ['sandbox', join(taskDir, 'sandbox')]
  ] as const) {
    for (const relPath of walkFiles(dir)) {
      const fullPath = join(dir, relPath)
      hash.update(`${label}/${relPath}\0`)
      const stats = lstatSync(fullPath)
      if (stats.isSymbolicLink()) {
        hash.update('symlink:')
        hash.update(readlinkSync(fullPath))
      } else {
        hash.update(readFileSync(fullPath))
      }
      hash.update('\0')
    }
  }
  return hash.digest('hex').slice(0, 16)
}

function validateUsage(value: unknown, path: string, errors: string[]): MockUsageSpec | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)) {
    errors.push(`${path}: usage 必须是对象`)
    return undefined
  }
  const usage: MockUsageSpec = {}
  for (const key of ['prompt_tokens', 'completion_tokens', 'cached_tokens'] as const) {
    const raw = value[key]
    if (raw === undefined) continue
    if (!isNonNegativeInteger(raw)) {
      errors.push(`${path}.${key}: 必须是非负整数`)
      continue
    }
    usage[key] = raw
  }
  return usage
}

function validateMockResponse(
  value: unknown,
  path: string,
  errors: string[]
): MockResponseSpec | undefined {
  if (!isRecord(value)) {
    errors.push(`${path}: 必须是对象`)
    return undefined
  }
  const kind = value.kind
  if (kind === 'text') {
    if (typeof value.text !== 'string') {
      errors.push(`${path}.text: 必须是字符串`)
      return undefined
    }
    const usage = validateUsage(value.usage, `${path}.usage`, errors)
    return usage ? { kind, text: value.text, usage } : { kind, text: value.text }
  }
  if (kind === 'toolCall') {
    if (!Array.isArray(value.toolCalls) || value.toolCalls.length === 0) {
      errors.push(`${path}.toolCalls: 必须是非空数组`)
      return undefined
    }
    const toolCalls: MockToolCallSpec[] = []
    for (const [index, rawCall] of value.toolCalls.entries()) {
      const callPath = `${path}.toolCalls[${index}]`
      if (!isRecord(rawCall)) {
        errors.push(`${callPath}: 必须是对象`)
        continue
      }
      if (typeof rawCall.name !== 'string' || rawCall.name === '') {
        errors.push(`${callPath}.name: 必须是非空字符串`)
        continue
      }
      if (!isRecord(rawCall.arguments)) {
        errors.push(`${callPath}.arguments: 必须是对象`)
        continue
      }
      if (rawCall.id !== undefined && (typeof rawCall.id !== 'string' || rawCall.id === '')) {
        errors.push(`${callPath}.id: 必须是非空字符串`)
        continue
      }
      toolCalls.push({
        ...(typeof rawCall.id === 'string' ? { id: rawCall.id } : {}),
        name: rawCall.name,
        arguments: rawCall.arguments
      })
    }
    if (toolCalls.length !== value.toolCalls.length) return undefined
    const usage = validateUsage(value.usage, `${path}.usage`, errors)
    return usage ? { kind, toolCalls, usage } : { kind, toolCalls }
  }
  if (kind === 'httpError') {
    const status = value.status ?? 500
    if (!isPositiveInteger(status) || status < 400 || status > 599) {
      errors.push(`${path}.status: 必须是 400..599 的整数`)
      return undefined
    }
    if (value.body !== undefined && typeof value.body !== 'string') {
      errors.push(`${path}.body: 必须是字符串`)
      return undefined
    }
    return {
      kind,
      status,
      ...(typeof value.body === 'string' ? { body: value.body } : {})
    }
  }
  if (kind === 'streamError') {
    if (value.text !== undefined && typeof value.text !== 'string') {
      errors.push(`${path}.text: 必须是字符串`)
      return undefined
    }
    if (value.message !== undefined && typeof value.message !== 'string') {
      errors.push(`${path}.message: 必须是字符串`)
      return undefined
    }
    return {
      kind,
      ...(typeof value.text === 'string' ? { text: value.text } : {}),
      ...(typeof value.message === 'string' ? { message: value.message } : {})
    }
  }
  errors.push(`${path}.kind: 必须是 text / toolCall / httpError / streamError 之一`)
  return undefined
}

export function validateMockScenario(
  value: unknown,
  source: string
): { scenario?: MockScenario; errors: string[] } {
  const errors: string[] = []
  if (!isRecord(value)) {
    return { errors: [`${source}: mock.json 必须是对象`] }
  }
  if (value.schemaVersion !== MOCK_SCHEMA_VERSION) {
    errors.push(`${source}.schemaVersion: 必须是 ${MOCK_SCHEMA_VERSION}`)
  }
  const onExhausted = value.onExhausted === undefined ? 'error' : value.onExhausted
  if (onExhausted !== 'error' && onExhausted !== 'repeatLast') {
    errors.push(`${source}.onExhausted: 必须是 error 或 repeatLast`)
  }
  if (!Array.isArray(value.responses) || value.responses.length === 0) {
    errors.push(`${source}.responses: 必须是非空数组`)
    return { errors }
  }
  const responses: MockResponseSpec[] = []
  for (const [index, raw] of value.responses.entries()) {
    const parsed = validateMockResponse(raw, `${source}.responses[${index}]`, errors)
    if (parsed) responses.push(parsed)
  }
  if (errors.length > 0) return { errors }
  return {
    scenario: {
      schemaVersion: MOCK_SCHEMA_VERSION,
      onExhausted: onExhausted as 'error' | 'repeatLast',
      responses
    },
    errors
  }
}

function scanVerifyImports(
  verifyText: string,
  verifyPath: string,
  workspaceDir: string,
  sandboxDir: string
): string[] {
  const errors: string[] = []
  const importRegex = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g
  for (const match of verifyText.matchAll(importRegex)) {
    const specifier = match[1]
    if (!specifier || specifier.startsWith('node:') || specifier.startsWith('bun:')) continue
    if (!specifier.startsWith('.') && !isAbsolute(specifier)) continue
    const resolved = resolve(verifyPath, '..', specifier)
    for (const forbidden of [workspaceDir, sandboxDir]) {
      const rel = relative(forbidden, resolved)
      if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
        errors.push(
          `${verifyPath}: verify.ts 禁止静态 import workspace/sandbox 内文件 (${specifier})；请用运行时动态 import 或 verify/ 隐藏测试`
        )
        break
      }
    }
  }
  const dynamicRegex = /import\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const match of verifyText.matchAll(dynamicRegex)) {
    const specifier = match[1]
    if (!specifier || !specifier.startsWith('.')) continue
    const resolved = resolve(verifyPath, '..', specifier)
    for (const forbidden of [workspaceDir, sandboxDir]) {
      const rel = relative(forbidden, resolved)
      if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) {
        errors.push(
          `${verifyPath}: verify.ts 禁止静态字面量 import workspace/sandbox 内文件 (${specifier})；请用计算后的动态路径`
        )
        break
      }
    }
  }
  return errors
}

function validateSteps(rawSteps: unknown, taskDir: string, errors: string[]): TaskStep[] {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    errors.push(`steps: 必须是非空数组`)
    return []
  }
  const steps: TaskStep[] = []
  for (const [index, raw] of rawSteps.entries()) {
    const path = `steps[${index}]`
    if (!isRecord(raw)) {
      errors.push(`${path}: 必须是对象`)
      continue
    }
    if (typeof raw.prompt !== 'string' || raw.prompt.trim() === '') {
      errors.push(`${path}.prompt: 必须是非空字符串`)
      continue
    }
    const promptPath = resolve(taskDir, raw.prompt)
    if (!existsSync(promptPath) || !statSync(promptPath).isFile()) {
      errors.push(`${path}.prompt: 文件不存在 (${raw.prompt})`)
    } else if (readFileSync(promptPath, 'utf8').trim() === '') {
      errors.push(`${path}.prompt: 文件为空 (${raw.prompt})`)
    }
    let args: string[] | undefined
    if (raw.args !== undefined) {
      if (!Array.isArray(raw.args) || raw.args.some((item) => typeof item !== 'string')) {
        errors.push(`${path}.args: 必须是字符串数组`)
      } else if (raw.args.length > 1 || (raw.args.length === 1 && raw.args[0] !== '--continue')) {
        errors.push(`${path}.args: 仅允许 [] 或 ["--continue"]`)
      } else {
        args = [...raw.args]
      }
    }
    let expectExitCode: number | undefined
    if (raw.expectExitCode !== undefined) {
      if (
        typeof raw.expectExitCode !== 'number' ||
        !Number.isInteger(raw.expectExitCode) ||
        raw.expectExitCode < 0 ||
        raw.expectExitCode > 255
      ) {
        errors.push(`${path}.expectExitCode: 必须是 0..255 的整数`)
      } else {
        expectExitCode = raw.expectExitCode
      }
    }
    steps.push({
      prompt: raw.prompt,
      ...(args ? { args } : {}),
      ...(expectExitCode !== undefined ? { expectExitCode } : {})
    })
  }
  return steps
}

export function validateTaskDirectory(
  taskDir: string,
  dirName: string
): {
  task?: LoadedTask
  errors: string[]
} {
  const errors: string[] = []
  const manifestPath = join(taskDir, 'task.json')
  if (!existsSync(manifestPath)) {
    return { errors: [`${dirName}: 缺少 task.json`] }
  }
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    return {
      errors: [
        `${dirName}/task.json: JSON 解析失败 (${error instanceof Error ? error.message : String(error)})`
      ]
    }
  }
  if (!isRecord(raw)) {
    return { errors: [`${dirName}/task.json: 必须是对象`] }
  }

  if (raw.schemaVersion !== TASK_SCHEMA_VERSION) {
    errors.push(`${dirName}.schemaVersion: 必须是 ${TASK_SCHEMA_VERSION}`)
  }
  if (typeof raw.id !== 'string' || raw.id !== dirName) {
    errors.push(`${dirName}.id: 必须与目录名一致 (${dirName})`)
  }
  if (typeof raw.title !== 'string' || raw.title.trim() === '') {
    errors.push(`${dirName}.title: 必须是非空字符串`)
  }
  if (
    typeof raw.category !== 'string' ||
    !(CATEGORIES as readonly string[]).includes(raw.category)
  ) {
    errors.push(`${dirName}.category: 必须是 ${CATEGORIES.join(' / ')} 之一`)
  }
  if (
    typeof raw.difficulty !== 'string' ||
    !(DIFFICULTIES as readonly string[]).includes(raw.difficulty)
  ) {
    errors.push(`${dirName}.difficulty: 必须是 ${DIFFICULTIES.join(' / ')} 之一`)
  }
  if (typeof raw.split !== 'string' || !(SPLITS as readonly string[]).includes(raw.split)) {
    errors.push(`${dirName}.split: 必须是 ${SPLITS.join(' / ')} 之一`)
  }
  if (raw.quick !== undefined && typeof raw.quick !== 'boolean') {
    errors.push(`${dirName}.quick: 必须是 boolean`)
  }
  if (
    raw.tags !== undefined &&
    (!Array.isArray(raw.tags) || raw.tags.some((tag) => typeof tag !== 'string'))
  ) {
    errors.push(`${dirName}.tags: 必须是字符串数组`)
  }
  for (const key of ['timeoutSec', 'maxTurns', 'contextWindow', 'verifyTimeoutSec'] as const) {
    if (raw[key] !== undefined && !isPositiveInteger(raw[key])) {
      errors.push(`${dirName}.${key}: 必须是正整数`)
    }
  }
  if (raw.requiresUsage !== undefined && typeof raw.requiresUsage !== 'boolean') {
    errors.push(`${dirName}.requiresUsage: 必须是 boolean`)
  }
  const provider = raw.provider ?? 'model'
  if (provider !== 'model' && provider !== 'mock') {
    errors.push(`${dirName}.provider: 必须是 model 或 mock`)
  }
  if (
    raw.mockScript !== undefined &&
    (typeof raw.mockScript !== 'string' || raw.mockScript === '')
  ) {
    errors.push(`${dirName}.mockScript: 必须是非空字符串`)
  }
  if (provider === 'mock' && raw.mockScript === undefined) {
    errors.push(`${dirName}: provider=mock 时必须提供 mockScript`)
  }
  if (provider === 'model' && raw.mockScript !== undefined) {
    errors.push(`${dirName}: provider=model 时不应提供 mockScript`)
  }
  if (raw.redactValues !== undefined) {
    if (
      !Array.isArray(raw.redactValues) ||
      raw.redactValues.some((value) => typeof value !== 'string' || value === '')
    ) {
      errors.push(`${dirName}.redactValues: 必须是非空字符串数组`)
    }
  }

  const steps = validateSteps(raw.steps, taskDir, errors)

  const workspaceDir = join(taskDir, 'workspace')
  if (!existsSync(workspaceDir) || !statSync(workspaceDir).isDirectory()) {
    errors.push(`${dirName}: 缺少 workspace/ 目录`)
  }
  const sandboxDir = join(taskDir, 'sandbox')
  if (existsSync(sandboxDir)) {
    if (!statSync(sandboxDir).isDirectory()) {
      errors.push(`${dirName}: sandbox 必须是目录`)
    } else if (existsSync(join(sandboxDir, 'workspace'))) {
      errors.push(`${dirName}: sandbox/ 内禁止出现 workspace 条目`)
    }
  }

  let mockScenario: MockScenario | undefined
  if (provider === 'mock' && typeof raw.mockScript === 'string') {
    const mockPath = resolve(taskDir, raw.mockScript)
    if (!existsSync(mockPath) || !statSync(mockPath).isFile()) {
      errors.push(`${dirName}.mockScript: 文件不存在 (${raw.mockScript})`)
    } else {
      try {
        const parsed = JSON.parse(readFileSync(mockPath, 'utf8'))
        const mockResult = validateMockScenario(parsed, `${dirName}/${raw.mockScript}`)
        errors.push(...mockResult.errors)
        mockScenario = mockResult.scenario
      } catch (error) {
        errors.push(
          `${dirName}/${raw.mockScript}: JSON 解析失败 (${error instanceof Error ? error.message : String(error)})`
        )
      }
    }
  }

  let verifyPath = ''
  if (typeof raw.verify !== 'string' || raw.verify.trim() === '') {
    errors.push(`${dirName}.verify: 必须是非空字符串`)
  } else {
    verifyPath = resolve(taskDir, raw.verify)
    if (!existsSync(verifyPath) || !statSync(verifyPath).isFile()) {
      errors.push(`${dirName}.verify: 文件不存在 (${raw.verify})`)
    } else {
      const relWorkspace = relative(workspaceDir, verifyPath)
      if (!relWorkspace.startsWith('..') && !isAbsolute(relWorkspace)) {
        errors.push(`${dirName}.verify: verify 脚本禁止位于 workspace/ 内`)
      }
      if (isAbsolute(raw.verify)) {
        errors.push(`${dirName}.verify: 必须是相对任务目录的路径`)
      }
      const verifyText = readFileSync(verifyPath, 'utf8')
      errors.push(...scanVerifyImports(verifyText, verifyPath, workspaceDir, sandboxDir))
    }
  }

  if (errors.length > 0) return { errors }
  const task: LoadedTask = {
    manifest: {
      schemaVersion: TASK_SCHEMA_VERSION,
      id: raw.id as string,
      title: raw.title as string,
      category: raw.category as TaskCategory,
      difficulty: raw.difficulty as Difficulty,
      split: raw.split as TaskManifest['split'],
      ...(raw.quick !== undefined ? { quick: raw.quick as boolean } : {}),
      ...(raw.tags !== undefined ? { tags: raw.tags as string[] } : {}),
      ...(raw.timeoutSec !== undefined ? { timeoutSec: raw.timeoutSec as number } : {}),
      ...(raw.maxTurns !== undefined ? { maxTurns: raw.maxTurns as number } : {}),
      ...(raw.contextWindow !== undefined ? { contextWindow: raw.contextWindow as number } : {}),
      ...(raw.requiresUsage !== undefined ? { requiresUsage: raw.requiresUsage as boolean } : {}),
      ...(raw.provider !== undefined ? { provider: raw.provider as 'model' | 'mock' } : {}),
      ...(raw.mockScript !== undefined ? { mockScript: raw.mockScript as string } : {}),
      ...(raw.verifyTimeoutSec !== undefined
        ? { verifyTimeoutSec: raw.verifyTimeoutSec as number }
        : {}),
      ...(raw.redactValues !== undefined ? { redactValues: raw.redactValues as string[] } : {}),
      steps,
      verify: raw.verify as string
    },
    dir: taskDir,
    fixtureHash: computeFixtureHash(taskDir),
    ...(mockScenario ? { mockScenario } : {})
  }
  return { task, errors: [] }
}

export function loadTasks(tasksRoot: string): LoadTasksResult {
  const tasks: LoadedTask[] = []
  const errors: string[] = []
  if (!existsSync(tasksRoot) || !statSync(tasksRoot).isDirectory()) {
    return { tasks, errors: [`tasks 目录不存在: ${tasksRoot}`] }
  }
  const seenIds = new Set<string>()
  for (const dirName of readdirSync(tasksRoot).sort()) {
    if (dirName.startsWith('.')) continue
    const taskDir = join(tasksRoot, dirName)
    if (!statSync(taskDir).isDirectory()) continue
    const result = validateTaskDirectory(taskDir, dirName)
    if (result.errors.length > 0) {
      errors.push(...result.errors)
      continue
    }
    if (!result.task) continue
    if (seenIds.has(result.task.manifest.id)) {
      errors.push(`${dirName}: 任务 id 重复 (${result.task.manifest.id})`)
      continue
    }
    seenIds.add(result.task.manifest.id)
    tasks.push(result.task)
  }
  return { tasks, errors }
}

export function loadTasksOrThrow(tasksRoot: string): LoadedTask[] {
  const { tasks, errors } = loadTasks(tasksRoot)
  if (errors.length > 0) {
    throw new Error(`任务集校验失败:\n${errors.map((error) => `  - ${error}`).join('\n')}`)
  }
  return tasks
}

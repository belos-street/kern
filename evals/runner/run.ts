import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { startAuthProxy, type AuthProxyHandle } from './auth-proxy.ts'
import { runCliStep, runVerifyProcess } from './kern-runner.ts'
import { startMockOpenAIServer, type MockServerHandle } from '../mocks/openai-server.ts'
import { redactText, renderMarkdownReport, truncateToBytes } from './report.ts'
import { collectWorkspaceChanges, createSandbox, type SandboxHandle } from './sandbox.ts'
import { aggregateResults, evaluateTrial } from './score.ts'
import { loadTasks, loadTasksOrThrow } from './task-loader.ts'
import { computeTraceMetrics } from './trace.ts'
import {
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_VERIFY_TIMEOUT_SEC,
  EVAL_VERSION,
  type EvalSummary,
  type LoadedTask,
  type StepResult,
  type TraceMetrics,
  type TrialResult,
  type VerifyResult
} from './types.ts'

const REPO_ROOT = resolve(import.meta.dir, '../..')
const TASKS_ROOT = join(REPO_ROOT, 'evals/tasks')
const HELP = `KernBench 能力评测 runner

用法:
  bun run eval -- [options]
  bun run eval:quick
  bun run eval:validate

选项:
  --task <id|glob>            选择任务（支持 * 通配）
  --category <category>       按类别筛选
  --tag <tag>                 按 tag 筛选
  --split dev|holdout|all     默认 dev（保护 holdout）
  --quick                     只跑 quick:true 的任务
  --mock                      只跑 provider=mock 的任务
  --trials <n>                每任务重复次数（默认 1）
  --model <id>                覆盖模型 id
  --base-url <url>            覆盖 upstream baseUrl
  --no-api-key                不注入 API Key
  --reasoning-effort <level>  off|low|medium|high|xhigh
  --context-window <n>        覆盖默认 context window（任务 manifest 优先）
  --output <dir>              报告输出目录（默认 evals/results/<runId>）
  --keep-sandbox              保留临时沙箱（排查用）
  --validate                  只校验任务集，不调用模型
  -h, --help                  显示帮助
`

const REASONING_LEVELS = ['off', 'low', 'medium', 'high', 'xhigh'] as const

interface CliOptions {
  task?: string
  category?: string
  tag?: string
  split?: 'dev' | 'holdout' | 'all'
  quick: boolean
  mock: boolean
  trials: number
  model?: string
  baseUrl?: string
  noApiKey: boolean
  reasoningEffort?: string
  contextWindow?: number
  output?: string
  validate: boolean
  keepSandbox: boolean
  help: boolean
}

function parsePositiveInt(raw: string, flag: string): number {
  const value = Number(raw)
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${flag} 必须是正整数: ${raw}`)
  }
  return value
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    quick: false,
    mock: false,
    trials: 1,
    noApiKey: false,
    validate: false,
    keepSandbox: false,
    help: false
  }
  const takeValue = (flag: string, index: number): [string, number] => {
    const value = argv[index + 1]
    if (value === undefined || value === '') throw new Error(`缺少 ${flag} 的参数值`)
    return [value, index + 1]
  }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!
    switch (token) {
      case '-h':
      case '--help':
        options.help = true
        break
      case '--quick':
        options.quick = true
        break
      case '--mock':
        options.mock = true
        break
      case '--no-api-key':
        options.noApiKey = true
        break
      case '--validate':
        options.validate = true
        break
      case '--keep-sandbox':
        options.keepSandbox = true
        break
      case '--task': {
        const [value, next] = takeValue(token, index)
        options.task = value
        index = next
        break
      }
      case '--category': {
        const [value, next] = takeValue(token, index)
        options.category = value
        index = next
        break
      }
      case '--tag': {
        const [value, next] = takeValue(token, index)
        options.tag = value
        index = next
        break
      }
      case '--split': {
        const [value, next] = takeValue(token, index)
        if (value !== 'dev' && value !== 'holdout' && value !== 'all') {
          throw new Error(`--split 必须是 dev / holdout / all: ${value}`)
        }
        options.split = value
        index = next
        break
      }
      case '--trials': {
        const [value, next] = takeValue(token, index)
        options.trials = parsePositiveInt(value, '--trials')
        index = next
        break
      }
      case '--model': {
        const [value, next] = takeValue(token, index)
        options.model = value
        index = next
        break
      }
      case '--base-url': {
        const [value, next] = takeValue(token, index)
        options.baseUrl = value
        index = next
        break
      }
      case '--reasoning-effort': {
        const [value, next] = takeValue(token, index)
        if (!(REASONING_LEVELS as readonly string[]).includes(value)) {
          throw new Error(`--reasoning-effort 非法: ${value}`)
        }
        options.reasoningEffort = value
        index = next
        break
      }
      case '--context-window': {
        const [value, next] = takeValue(token, index)
        options.contextWindow = parsePositiveInt(value, '--context-window')
        index = next
        break
      }
      case '--output': {
        const [value, next] = takeValue(token, index)
        options.output = value
        index = next
        break
      }
      default:
        throw new Error(`未知参数: ${token}`)
    }
  }
  return options
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^${escaped.replaceAll('*', '.*').replaceAll('?', '.')}$`)
}

function isLocalHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]'
  )
}

interface EvalConfig {
  model: string
  upstreamBaseUrl: string
  upstreamHost: string
  apiKey: string
  contextWindow?: number
  reasoningEffort?: string
}

function resolveConfig(options: CliOptions): EvalConfig {
  const env = process.env
  const model = options.model ?? env.KERN_MODEL ?? env.DEFAULT_MODEL ?? 'gpt-4o-mini'
  const rawBaseUrl =
    options.baseUrl ?? env.KERN_BASE_URL ?? env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1'
  let parsedUrl: URL
  try {
    parsedUrl = new URL(rawBaseUrl)
  } catch {
    throw new Error(`baseUrl 非法: ${rawBaseUrl}`)
  }
  const upstreamBaseUrl = rawBaseUrl.replace(/\/+$/, '')
  const local = isLocalHost(parsedUrl.hostname)
  const apiKey =
    options.noApiKey || local
      ? ''
      : (env.KERN_API_KEY ?? env.OPENCODE_API_KEY ?? env.OPENAI_API_KEY ?? '')

  const reasoningEffort = options.reasoningEffort ?? env.KERN_REASONING_EFFORT
  if (
    reasoningEffort !== undefined &&
    !(REASONING_LEVELS as readonly string[]).includes(reasoningEffort)
  ) {
    throw new Error(`KERN_REASONING_EFFORT 非法: ${reasoningEffort}`)
  }
  let envContextWindow: number | undefined
  if (env.KERN_CONTEXT_WINDOW !== undefined && env.KERN_CONTEXT_WINDOW !== '') {
    envContextWindow = parsePositiveInt(env.KERN_CONTEXT_WINDOW, 'KERN_CONTEXT_WINDOW')
  }
  return {
    model,
    upstreamBaseUrl,
    upstreamHost: parsedUrl.hostname,
    apiKey,
    ...(options.contextWindow !== undefined
      ? { contextWindow: options.contextWindow }
      : envContextWindow !== undefined
        ? { contextWindow: envContextWindow }
        : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {})
  }
}

async function preflightUpstream(config: EvalConfig): Promise<void> {
  const endpoint = `${config.upstreamBaseUrl}/models`
  let response: Response
  try {
    response = await fetch(endpoint, {
      method: 'GET',
      headers: config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
      signal: AbortSignal.timeout(5000)
    })
  } catch (error) {
    throw new Error(
      `模型端点预检网络失败（${config.upstreamHost}）: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    )
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error(`模型端点预检鉴权失败 (HTTP ${response.status})`)
  }
  if (!response.ok) {
    console.warn(`[eval] preflight GET /models 返回 HTTP ${response.status}，跳过模型列表校验继续`)
  }
}

function selectTasks(tasks: LoadedTask[], options: CliOptions): LoadedTask[] {
  const split = options.split ?? 'dev'
  let selected = tasks
  if (options.mock) {
    selected = selected.filter((task) => task.manifest.provider === 'mock')
  }
  if (options.task) {
    const matcher = globToRegExp(options.task)
    selected = selected.filter((task) => matcher.test(task.manifest.id))
  }
  if (options.category) {
    selected = selected.filter((task) => task.manifest.category === options.category)
  }
  if (options.tag) {
    selected = selected.filter((task) => task.manifest.tags?.includes(options.tag!) === true)
  }
  if (options.quick) {
    selected = selected.filter((task) => task.manifest.quick === true)
  }
  if (split !== 'all') {
    selected = selected.filter((task) => task.manifest.split === split)
  }
  if (selected.length === 0) {
    const hints: string[] = []
    if (options.mock) hints.push('--mock 只匹配 provider=mock 的任务')
    if (split === 'dev')
      hints.push('默认只跑 dev，如需 holdout 请传 --split holdout 或 --split all')
    const hintText = hints.length > 0 ? `（${hints.join('；')}）` : ''
    throw new Error(`没有匹配的任务${hintText}`)
  }
  return selected
}

function getKernGitInfo(): { commit: string; dirty: boolean } {
  try {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    const status = execFileSync('git', ['status', '--porcelain'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
    return { commit, dirty: status.trim() !== '' }
  } catch {
    return { commit: 'unknown', dirty: false }
  }
}

function ensureUniqueDir(path: string): string {
  if (!existsSync(path)) return path
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${path}-${suffix}`
    if (!existsSync(candidate)) return candidate
  }
  return `${path}-${randomUUID().slice(0, 8)}`
}

function emptyMetrics(): TraceMetrics {
  return {
    turns: 0,
    assistantMessages: 0,
    toolCalls: 0,
    toolCallsByName: {},
    failedToolCalls: 0,
    toolErrorRate: null,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
    usageReported: false,
    modelDurationMs: 0,
    invalidJsonLines: 0,
    providerErrorFromEvents: false,
    maxTurnsHit: false,
    aborted: false
  }
}

function writeJsonFile(path: string, value: unknown, secrets: string[]): void {
  mkdirSync(dirname(path), { recursive: true })
  const raw = JSON.stringify(value, null, 2)
  writeFileSync(path, `${redactText(raw, secrets)}\n`, 'utf8')
}

function redactResult(result: TrialResult, secrets: string[]): TrialResult {
  return JSON.parse(redactText(JSON.stringify(result), secrets)) as TrialResult
}

function eventsToText(events: Array<Record<string, unknown>>): string {
  if (events.length === 0) return ''
  return `${events.map((event) => JSON.stringify(event)).join('\n')}\n`
}

interface TrialContext {
  task: LoadedTask
  trial: number
  config: EvalConfig
  outputDir: string
  runId: string
  keepSandbox: boolean
}

async function runTrial(context: TrialContext): Promise<TrialResult> {
  const { task, trial, config, outputDir, runId, keepSandbox } = context
  const manifest = task.manifest
  const secrets = [config.apiKey, ...(manifest.redactValues ?? [])].filter(
    (secret) => secret.length > 0
  )
  let sandbox: SandboxHandle | undefined
  let proxy: AuthProxyHandle | undefined
  let mockServer: MockServerHandle | undefined

  try {
    sandbox = createSandbox(task)
    const provider = manifest.provider ?? 'model'
    let childBaseUrl: string
    if (provider === 'mock') {
      if (!task.mockScenario) throw new Error(`任务 ${manifest.id} 缺少 mockScenario`)
      mockServer = startMockOpenAIServer(task.mockScenario)
      childBaseUrl = mockServer.baseUrl
    } else {
      proxy = startAuthProxy({
        upstreamBaseUrl: config.upstreamBaseUrl,
        apiKey: config.apiKey,
        sessionId: `${runId}-${manifest.id}-${trial}`
      })
      childBaseUrl = proxy.baseUrl
    }

    const contextWindow = manifest.contextWindow ?? config.contextWindow ?? DEFAULT_CONTEXT_WINDOW
    const steps: StepResult[] = []
    const events: Array<Record<string, unknown>> = []
    const stdoutParts: string[] = []
    const stderrParts: string[] = []
    let invalidJsonLines = 0

    for (const [stepIndex, step] of manifest.steps.entries()) {
      const prompt = readFileSync(resolve(task.dir, step.prompt), 'utf8').trim()
      const run = await runCliStep({
        repoRoot: REPO_ROOT,
        sandbox,
        manifest,
        step,
        stepIndex,
        prompt,
        baseUrl: childBaseUrl,
        model: config.model,
        contextWindow,
        ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {})
      })
      steps.push({
        index: stepIndex,
        exitCode: run.exitCode,
        expectedExitCode: step.expectExitCode ?? 0,
        timedOut: run.timedOut,
        signal: run.signal,
        wallMs: run.wallMs
      })
      events.push(...run.events)
      invalidJsonLines += run.invalidJsonLines
      stdoutParts.push(run.stdout)
      stderrParts.push(run.stderr)
    }

    const rawStdout = stdoutParts.join('')
    const rawStderr = stderrParts.join('')
    const changes = collectWorkspaceChanges(sandbox)

    const artifactsDir = sandbox.artifactsDir
    mkdirSync(artifactsDir, { recursive: true })
    writeFileSync(join(artifactsDir, 'events.jsonl'), eventsToText(events), 'utf8')
    writeFileSync(join(artifactsDir, 'stdout.txt'), rawStdout, 'utf8')
    writeFileSync(join(artifactsDir, 'stderr.txt'), rawStderr, 'utf8')
    writeFileSync(join(artifactsDir, 'steps.json'), JSON.stringify(steps, null, 2), 'utf8')
    writeFileSync(join(artifactsDir, 'diff.patch'), changes.diffPatch, 'utf8')
    writeFileSync(join(artifactsDir, 'files.txt'), changes.filesText, 'utf8')

    const verifyTimeoutSec = manifest.verifyTimeoutSec ?? DEFAULT_VERIFY_TIMEOUT_SEC
    const verifyRun = await runVerifyProcess({
      verifyPath: resolve(task.dir, manifest.verify),
      sandbox,
      timeoutMs: verifyTimeoutSec * 1000
    })
    const verifyLogText = [
      verifyRun.stdout ? `--- verify stdout ---\n${verifyRun.stdout}` : '',
      verifyRun.stderr ? `--- verify stderr ---\n${verifyRun.stderr}` : ''
    ]
      .filter(Boolean)
      .join('\n')
    writeFileSync(join(artifactsDir, 'verify.log'), verifyLogText, 'utf8')

    const verifyResultPath = resolve(sandbox.rootDir, 'verify-result.json')
    let verifyRawResult: string | undefined
    if (existsSync(verifyResultPath)) {
      verifyRawResult = readFileSync(verifyResultPath, 'utf8')
    }

    const metrics = computeTraceMetrics(events, steps, invalidJsonLines)
    const stepIntegrity = steps.map((step) => {
      const stepEvents = events.filter((event) => event.stepIndex === step.index)
      return {
        eventCount: stepEvents.length,
        hasAgentEnd: stepEvents.some((event) => event.type === 'agent_end')
      }
    })
    const proxyHttpErrors = proxy
      ? proxy.logs.filter((entry) => entry.status >= 400 && entry.status !== 499).length
      : undefined

    const evaluation = evaluateTrial({
      requiresUsage: manifest.requiresUsage === true,
      steps,
      stepIntegrity,
      metrics,
      verifyExitCode: verifyRun.exitCode,
      verifyTimedOut: verifyRun.timedOut,
      ...(verifyRawResult !== undefined ? { verifyRawResult } : {}),
      ...(proxyHttpErrors !== undefined ? { proxyHttpErrors } : {})
    })

    const verify: VerifyResult = {
      exitCode: verifyRun.exitCode,
      timedOut: verifyRun.timedOut,
      ...(evaluation.verifyOutput ? { output: evaluation.verifyOutput } : {}),
      ...(evaluation.verifyReason ? { reason: evaluation.verifyReason } : {})
    }

    const trialDir = join(outputDir, 'tasks', manifest.id, `trial-${trial}`)
    const rawResult: TrialResult = {
      taskId: manifest.id,
      title: manifest.title,
      category: manifest.category,
      difficulty: manifest.difficulty,
      split: manifest.split,
      trial,
      status: evaluation.status,
      ...(evaluation.failureKind ? { failureKind: evaluation.failureKind } : {}),
      ...(evaluation.reason ? { reason: evaluation.reason } : {}),
      steps,
      metrics,
      verify,
      ...(config.upstreamHost ? { upstreamHost: config.upstreamHost } : {}),
      ...(proxyHttpErrors !== undefined ? { proxyHttpErrors } : {}),
      fixtureHash: task.fixtureHash,
      outputDir: trialDir
    }
    const result = redactResult(rawResult, secrets)
    writeJsonFile(join(trialDir, 'result.json'), result, secrets)
    writeFileSync(
      join(trialDir, 'events.jsonl'),
      truncateToBytes(redactText(eventsToText(events), secrets), 5 * 1024 * 1024),
      'utf8'
    )
    writeFileSync(
      join(trialDir, 'stdout.txt'),
      truncateToBytes(redactText(rawStdout, secrets), 1024 * 1024),
      'utf8'
    )
    writeFileSync(
      join(trialDir, 'stderr.txt'),
      truncateToBytes(redactText(rawStderr, secrets), 1024 * 1024),
      'utf8'
    )
    writeJsonFile(join(trialDir, 'steps.json'), steps, secrets)
    writeFileSync(
      join(trialDir, 'diff.patch'),
      truncateToBytes(redactText(changes.diffPatch, secrets), 2 * 1024 * 1024),
      'utf8'
    )
    writeFileSync(
      join(trialDir, 'files.txt'),
      truncateToBytes(redactText(changes.filesText, secrets), 256 * 1024),
      'utf8'
    )
    writeFileSync(
      join(trialDir, 'verify.log'),
      truncateToBytes(redactText(verifyLogText, secrets), 512 * 1024),
      'utf8'
    )
    return result
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const trialDir = join(outputDir, 'tasks', manifest.id, `trial-${trial}`)
    const rawResult: TrialResult = {
      taskId: manifest.id,
      title: manifest.title,
      category: manifest.category,
      difficulty: manifest.difficulty,
      split: manifest.split,
      trial,
      status: 'failed',
      failureKind: 'harness_error',
      reason: `runner 异常: ${message}`,
      steps: [],
      metrics: emptyMetrics(),
      verify: { exitCode: null, timedOut: false },
      fixtureHash: task.fixtureHash,
      outputDir: trialDir
    }
    const result = redactResult(rawResult, secrets)
    try {
      writeJsonFile(join(trialDir, 'result.json'), result, secrets)
    } catch {
      // 输出目录不可写时仍返回结果
    }
    return result
  } finally {
    if (proxy) await proxy.close().catch(() => {})
    if (mockServer) await mockServer.close().catch(() => {})
    if (sandbox) {
      if (keepSandbox) {
        console.log(`[eval] 保留沙箱: ${sandbox.rootDir}`)
      } else {
        sandbox.cleanup()
      }
    }
  }
}

async function main(argv: string[]): Promise<number> {
  let options: CliOptions
  try {
    options = parseArgs(argv)
  } catch (error) {
    console.error(`[eval] ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
  if (options.help) {
    console.log(HELP)
    return 0
  }

  if (options.validate) {
    const { tasks, errors } = loadTasks(TASKS_ROOT)
    if (errors.length > 0) {
      console.error(`eval:validate 失败（${errors.length} 个问题）:`)
      for (const error of errors) console.error(`  - ${error}`)
      return 1
    }
    const dev = tasks.filter((task) => task.manifest.split === 'dev').length
    const holdout = tasks.filter((task) => task.manifest.split === 'holdout').length
    const quick = tasks.filter((task) => task.manifest.quick === true).length
    const mockTasks = tasks.filter((task) => task.manifest.provider === 'mock').length
    console.log(
      `eval:validate 通过: ${tasks.length} tasks (dev=${dev}, holdout=${holdout}, quick=${quick}, mock=${mockTasks})`
    )
    return 0
  }

  let tasks: LoadedTask[]
  let selected: LoadedTask[]
  let config: EvalConfig
  try {
    tasks = loadTasksOrThrow(TASKS_ROOT)
    selected = selectTasks(tasks, options)
    config = resolveConfig(options)
    if (selected.some((task) => (task.manifest.provider ?? 'model') === 'model')) {
      await preflightUpstream(config)
    }
  } catch (error) {
    console.error(`[eval] ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }

  const gitInfo = getKernGitInfo()
  const startedAt = new Date().toISOString()
  const timestamp = startedAt.replace(/[-:T]/g, '').slice(0, 14)
  const modelSafe = config.model.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 40)
  const runId = `${timestamp}-${modelSafe}`
  const outputDir = options.output
    ? resolve(options.output)
    : ensureUniqueDir(join(REPO_ROOT, 'evals/results', runId))
  mkdirSync(outputDir, { recursive: true })

  const results: TrialResult[] = []
  for (const task of selected) {
    for (let trial = 1; trial <= options.trials; trial += 1) {
      process.stdout.write(`[eval] ${task.manifest.id} trial ${trial}/${options.trials} ... `)
      const result = await runTrial({
        task,
        trial,
        config,
        outputDir,
        runId,
        keepSandbox: options.keepSandbox
      })
      results.push(result)
      const suffix = result.failureKind ? ` (${result.failureKind})` : ''
      process.stdout.write(`${result.status}${suffix}\n`)
    }
  }

  const finishedAt = new Date().toISOString()
  const summary: EvalSummary = aggregateResults(
    {
      evalVersion: EVAL_VERSION,
      runId,
      startedAt,
      finishedAt,
      kernCommit: gitInfo.commit,
      kernDirty: gitInfo.dirty,
      model: config.model,
      upstreamHost: config.upstreamHost,
      ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {}),
      trials: options.trials,
      taskCount: selected.length
    },
    results
  )
  const allSecrets = [
    config.apiKey,
    ...selected.flatMap((task) => task.manifest.redactValues ?? [])
  ].filter((secret) => secret.length > 0)

  writeJsonFile(
    join(outputDir, 'run.json'),
    {
      evalVersion: EVAL_VERSION,
      runId,
      startedAt,
      finishedAt,
      kernCommit: gitInfo.commit,
      kernDirty: gitInfo.dirty,
      model: config.model,
      upstreamHost: config.upstreamHost,
      reasoningEffort: config.reasoningEffort,
      trials: options.trials,
      taskCount: selected.length,
      tasks: selected.map((task) => ({
        id: task.manifest.id,
        category: task.manifest.category,
        split: task.manifest.split,
        difficulty: task.manifest.difficulty,
        provider: task.manifest.provider ?? 'model',
        fixtureHash: task.fixtureHash
      }))
    },
    allSecrets
  )
  writeJsonFile(join(outputDir, 'summary.json'), summary, allSecrets)
  writeFileSync(
    join(outputDir, 'report.md'),
    `${redactText(renderMarkdownReport(summary), allSecrets)}\n`,
    'utf8'
  )

  console.log('')
  console.log(
    `[eval] pass@1=${(summary.passAt1 * 100).toFixed(1)}% (${summary.passedTrials}/${summary.evaluatedTrials}, skipped=${summary.skippedTrials})`
  )
  console.log(
    `[eval] 报告: ${join(outputDir, 'report.md')} · 摘要: ${join(outputDir, 'summary.json')}`
  )
  return 0
}

if (import.meta.main) {
  main(Bun.argv.slice(2)).then((code) => process.exit(code))
}

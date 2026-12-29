import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LoadedTask } from './types.ts'

export interface SandboxHandle {
  rootDir: string
  workspaceDir: string
  homeDir: string
  sessionsDir: string
  artifactsDir: string
  tmpDir: string
  baselineSha: string
  baselineSnapshot: Record<string, string>
  cleanup(): void
}

export interface FileChange {
  status: 'A' | 'M' | 'D'
  path: string
}

function hashFile(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function snapshotDirectory(root: string, prefix = ''): Record<string, string> {
  const snapshot: Record<string, string> = {}
  if (!existsSync(root)) return snapshot
  for (const name of readdirSync(root).sort()) {
    if (prefix === '' && name === '.git') continue
    const fullPath = join(root, name)
    const relPath = prefix === '' ? name : `${prefix}/${name}`
    const stats = lstatSync(fullPath)
    if (stats.isSymbolicLink()) {
      snapshot[relPath] = `symlink:${readlinkSync(fullPath)}`
    } else if (stats.isDirectory()) {
      Object.assign(snapshot, snapshotDirectory(fullPath, relPath))
    } else if (stats.isFile()) {
      snapshot[relPath] = hashFile(fullPath)
    }
  }
  return snapshot
}

export function snapshotWorkspace(root: string): Record<string, string> {
  return snapshotDirectory(root)
}

export function diffSnapshots(
  before: Record<string, string>,
  after: Record<string, string>
): FileChange[] {
  const changed: FileChange[] = []
  const paths = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const path of [...paths].sort()) {
    const prev = before[path]
    const next = after[path]
    if (prev === undefined && next !== undefined) changed.push({ status: 'A', path })
    else if (prev !== undefined && next === undefined) changed.push({ status: 'D', path })
    else if (prev !== next) changed.push({ status: 'M', path })
  }
  return changed
}

function gitEnv(sandbox: Pick<SandboxHandle, 'homeDir'>): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: sandbox.homeDir,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(sandbox.homeDir, '.gitconfig')
  }
  if (process.env.LANG) env.LANG = process.env.LANG
  return env
}

function runGit(
  args: string[],
  cwd: string,
  env: Record<string, string>,
  maxBuffer = 10 * 1024 * 1024
): string {
  return execFileSync('git', args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer
  })
}

export function createSandbox(task: LoadedTask): SandboxHandle {
  const rootDir = mkdtempSync(join(tmpdir(), `kern-eval-${task.manifest.id}-`))
  const workspaceDir = join(rootDir, 'workspace')
  const homeDir = join(rootDir, 'home')
  const sessionsDir = join(rootDir, 'sessions')
  const artifactsDir = join(rootDir, 'artifacts')
  const tmpDir = join(rootDir, 'tmp')
  mkdirSync(homeDir, { recursive: true })
  mkdirSync(sessionsDir, { recursive: true })
  mkdirSync(artifactsDir, { recursive: true })
  mkdirSync(tmpDir, { recursive: true })

  writeFileSync(
    join(homeDir, '.gitconfig'),
    [
      '[user]',
      '  name = Kern Eval',
      '  email = eval@example.invalid',
      '[init]',
      '  defaultBranch = main',
      '[commit]',
      '  gpgsign = false',
      ''
    ].join('\n')
  )

  cpSync(join(task.dir, 'workspace'), workspaceDir, { recursive: true })
  const taskSandboxDir = join(task.dir, 'sandbox')
  if (existsSync(taskSandboxDir)) {
    cpSync(taskSandboxDir, rootDir, { recursive: true, force: true })
  }

  const env = gitEnv({ homeDir })
  runGit(['init', '-q'], workspaceDir, env)
  runGit(['add', '-A'], workspaceDir, env)
  runGit(
    [
      '-c',
      'user.name=Kern Eval',
      '-c',
      'user.email=eval@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'baseline'
    ],
    workspaceDir,
    env
  )
  const baselineSha = runGit(['rev-parse', 'HEAD'], workspaceDir, env).trim()
  const baselineSnapshot = snapshotWorkspace(workspaceDir)

  return {
    rootDir,
    workspaceDir,
    homeDir,
    sessionsDir,
    artifactsDir,
    tmpDir,
    baselineSha,
    baselineSnapshot,
    cleanup(): void {
      rmSync(rootDir, { recursive: true, force: true })
    }
  }
}

/** 子进程最小环境：不带任何宿主密钥 /模型环境变量。 */
export function buildChildEnv(sandbox: SandboxHandle): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: sandbox.homeDir,
    TMPDIR: sandbox.tmpDir,
    KERN_SESSION_DIR: sandbox.sessionsDir,
    KERN_DISABLE_ENV_FILES: '1',
    NO_COLOR: '1',
    TERM: 'dumb'
  }
  if (process.env.LANG) env.LANG = process.env.LANG
  return env
}

export interface CollectedChanges {
  changes: FileChange[]
  filesText: string
  diffPatch: string
  diffError?: string
}

export function collectWorkspaceChanges(sandbox: SandboxHandle): CollectedChanges {
  const afterSnapshot = snapshotWorkspace(sandbox.workspaceDir)
  const changes = diffSnapshots(sandbox.baselineSnapshot, afterSnapshot)
  const filesText = changes.map((change) => `${change.status}\t${change.path}`).join('\n')
  const env = gitEnv({ homeDir: sandbox.homeDir })
  let diffPatch = ''
  let diffError: string | undefined
  try {
    runGit(['add', '-N', '--', '.'], sandbox.workspaceDir, env)
    diffPatch = runGit(['diff', '--binary', sandbox.baselineSha, '--'], sandbox.workspaceDir, env)
  } catch (error) {
    diffError = error instanceof Error ? error.message : String(error)
  }
  return {
    changes,
    filesText,
    diffPatch,
    ...(diffError ? { diffError } : {})
  }
}

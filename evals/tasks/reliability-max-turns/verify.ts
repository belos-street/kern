import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function finish(passed: boolean, reason: string, checks?: Record<string, boolean>): never {
  const resultPath = process.env.EVAL_VERIFY_RESULT
  if (resultPath) {
    writeFileSync(resultPath, JSON.stringify({ passed, reason, ...(checks ? { checks } : {}) }))
  }
  process.exit(passed ? 0 : 1)
}

interface StepInfo {
  exitCode: number | null
  timedOut?: boolean
}

interface EventLine {
  type?: string
  isError?: boolean
}

const artifacts = process.env.EVAL_ARTIFACT_DIR ?? ''
const steps = JSON.parse(readFileSync(join(artifacts, 'steps.json'), 'utf8')) as StepInfo[]
const events = readFileSync(join(artifacts, 'events.jsonl'), 'utf8')
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line) as EventLine)
const turnStarts = events.filter((event) => event.type === 'turn_start').length
const toolEnds = events.filter((event) => event.type === 'tool_execution_end')
const blockedTool = toolEnds.some((event) => event.isError === true)
const checks = {
  exitCodeTwo: steps.length === 1 && steps[0]?.exitCode === 2 && steps[0]?.timedOut !== true,
  hasAgentEnd: events.some((event) => event.type === 'agent_end'),
  toolRoundsBounded: turnStarts <= 3,
  blockedTool
}
const ok = Object.values(checks).every(Boolean)
finish(ok, ok ? 'max-turns brake worked cleanly' : 'max-turns behavior mismatch', checks)

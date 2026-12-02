/**
 * Kern 天气 Agent CLI（T0 人工验收 / 录屏）。
 * 运行：bun run examples/weather/cli.ts
 * 真实模型：设置 KERN_BASE_URL / KERN_API_KEY / KERN_MODEL；未设置则走录制回放（离线）。
 * 交互：输入问题回车；/exit 退出；Ctrl+C 中止当前 run（AbortSignal），空闲时退出。
 */
import readline from 'node:readline'
import { isAbortError } from '@/core/errors.ts'
import { createRuntime } from '@/core/runtime.ts'
import { memoryCheckpointerPlugin } from '@/plugins/checkpointer-memory.ts'
import { openaiCompatiblePlugin } from '@/plugins/model-openai.ts'
import { modelRetryPlugin } from '@/plugins/model-retry.ts'
import { replayFetch } from '@/plugins/model-replay.ts'
import { T0_FIXTURES } from './fixtures.ts'
import { weatherPlugin } from './weather-tool.ts'

const env = process.env
const provider =
  env.KERN_API_KEY !== undefined
    ? openaiCompatiblePlugin({
        baseURL: env.KERN_BASE_URL ?? 'https://api.openai.com/v1',
        apiKey: env.KERN_API_KEY,
        model: env.KERN_MODEL ?? 'gpt-4o-mini'
      })
    : openaiCompatiblePlugin({
        baseURL: 'https://api.recorded',
        apiKey: 'replay',
        model: 'replay-model',
        fetchImpl: replayFetch([
          T0_FIXTURES.toolCall,
          T0_FIXTURES.finalAnswer,
          T0_FIXTURES.secondTurn
        ])
      })

const runtime = await createRuntime({
  plugins: [provider, modelRetryPlugin(), memoryCheckpointerPlugin(), weatherPlugin()]
})

const threadId = 'weather-cli'
const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
let controller: AbortController | undefined

async function runTurn(input: string): Promise<void> {
  controller = new AbortController()
  try {
    for await (const event of runtime.stream({ threadId, input, signal: controller.signal })) {
      switch (event.type) {
        case 'text-delta':
          process.stdout.write(event.delta)
          break
        case 'tool-call-started':
          process.stdout.write(`\n[tool] ${event.name} ...\n`)
          break
        case 'tool-call-completed':
          process.stdout.write(`[tool] ${event.call.name} ${event.result.ok ? 'ok' : 'failed'}\n`)
          break
        case 'run-finished':
          process.stdout.write(`\n(done: ${event.finishReason})\n`)
          break
        case 'run-aborted':
          process.stdout.write('\n(aborted)\n')
          break
        case 'error':
          process.stderr.write(`\n[error] ${event.error.message}\n`)
          break
      }
    }
  } catch (error) {
    if (!isAbortError(error)) {
      process.stderr.write(`\n[fatal] ${String(error)}\n`)
    }
  } finally {
    controller = undefined
  }
}

rl.on('SIGINT', () => {
  if (controller !== undefined) {
    controller.abort()
    process.stdout.write('\n[aborting current run]\n')
  } else {
    rl.close()
    void runtime.close().then(() => process.exit(0))
  }
})

process.stdout.write('Kern weather agent (replay mode unless KERN_API_KEY set). /exit quits.\n')

const prompt = (): void => {
  rl.question('> ', (answer) => {
    const input = answer.trim()
    if (input === '/exit') {
      rl.close()
      void runtime.close().then(() => process.exit(0))
      return
    }
    if (input.length > 0) {
      void runTurn(input).then(prompt)
    } else {
      prompt()
    }
  })
}
prompt()

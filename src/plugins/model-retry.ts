import { ProviderError } from '@/core/errors.ts'
import type { KernelPlugin } from '@/core/hooks.ts'

export interface RetryOptions {
  maxAttempts?: number
  isRetryable?: (error: unknown) => boolean
  backoffMs?: number
}

/**
 * model-retry 插件：wrapModelCall AsyncGenerator 洋葱（design 03 §4）。
 * 只重试「尚未产出任何 chunk」的调用；首个 chunk 后失败不可重试（消费者已见部分响应）。
 */
export function modelRetryPlugin(options: RetryOptions = {}): KernelPlugin {
  const maxAttempts = options.maxAttempts ?? 3
  const backoffMs = options.backoffMs ?? 0
  const isRetryable =
    options.isRetryable ?? ((error) => error instanceof ProviderError && error.kind === 'retryable')

  return {
    name: 'model-retry',
    hooks: {
      wrapModelCall: async function* (req, ctx, next) {
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          let emitted = false
          try {
            for await (const chunk of next(req, ctx)) {
              emitted = true
              yield chunk
            }
            return
          } catch (error) {
            if (emitted || !isRetryable(error) || attempt === maxAttempts - 1) throw error
            if (backoffMs > 0) {
              await new Promise((resolve) => setTimeout(resolve, backoffMs * (attempt + 1)))
            }
          }
        }
      }
    }
  }
}

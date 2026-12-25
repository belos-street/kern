/** 构造消息与错误流的小工具，供 Providers / Models 共用。 */

import {
  createAssistantMessageEventStream,
  type AssistantMessageEventStream
} from './event-stream.ts'
import type { AssistantMessage, Model, Usage } from './types.ts'

export function emptyUsage(): Usage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 }
}

export function createAssistantErrorMessage(
  model: Model,
  errorMessage: string,
  stopReason: 'error' | 'aborted' = 'error'
): AssistantMessage {
  return {
    role: 'assistant',
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: emptyUsage(),
    stopReason,
    errorMessage,
    timestamp: Date.now()
  }
}

/** 直接以 error 结束的事件流（请求还没开始就失败时用，例如 Provider 未注册）。 */
export function createErrorStream(
  model: Model,
  errorMessage: string,
  reason: 'error' | 'aborted' = 'error'
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream()
  const error = createAssistantErrorMessage(model, errorMessage, reason)
  if (reason === 'aborted') {
    stream.push({ type: 'error', reason: 'aborted', error })
  } else {
    stream.push({ type: 'error', reason: 'error', error })
  }
  return stream
}

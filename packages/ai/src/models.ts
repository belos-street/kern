/**
 * Provider 注册表与模型集合。
 * 对齐 PI 的 Models：stream(model, context) 是所有上层调用模型的唯一入口。
 */

import type { AssistantMessageEventStream } from './event-stream.ts'
import { createErrorStream } from './messages.ts'
import type { AssistantMessage, Context, Model, StreamOptions } from './types.ts'

export interface Provider {
  readonly id: string
  /** 可选的静态模型目录，注册时进入 Models.getModel 索引。 */
  readonly models?: Model[]
  /** 契约：永不 throw，失败编码在返回的事件流里。 */
  stream(model: Model, context: Context, options?: StreamOptions): AssistantMessageEventStream
}

function modelKey(provider: string, id: string): string {
  return `${provider}/${id}`
}

export class Models {
  private providers = new Map<string, Provider>()
  private models = new Map<string, Model>()

  constructor(providers: Provider[] = []) {
    for (const provider of providers) this.setProvider(provider)
  }

  setProvider(provider: Provider): void {
    this.providers.set(provider.id, provider)
    for (const model of provider.models ?? []) {
      this.models.set(modelKey(model.provider, model.id), model)
    }
  }

  getProvider(id: string): Provider | undefined {
    return this.providers.get(id)
  }

  getModel(provider: string, id: string): Model | undefined {
    return this.models.get(modelKey(provider, id))
  }

  listModels(): Model[] {
    return [...this.models.values()]
  }

  stream(model: Model, context: Context, options?: StreamOptions): AssistantMessageEventStream {
    const provider = this.providers.get(model.provider)
    if (!provider) {
      return createErrorStream(model, `Provider "${model.provider}" is not registered`)
    }
    try {
      return provider.stream(model, context, options)
    } catch (error) {
      const aborted = options?.signal?.aborted === true
      const message = aborted
        ? 'Request was aborted'
        : error instanceof Error
          ? error.message
          : String(error)
      return createErrorStream(model, message, aborted ? 'aborted' : 'error')
    }
  }

  complete(model: Model, context: Context, options?: StreamOptions): Promise<AssistantMessage> {
    return this.stream(model, context, options).result()
  }
}

export function createModels(providers: Provider[] = []): Models {
  return new Models(providers)
}

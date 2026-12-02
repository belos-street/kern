/**
 * Provider 录制回放通用工具：把录制的 SSE 响应体按调用顺序回放，供 T 任务离线复现。
 * 真实模型用于人工验收 / 录屏；CI 走回放 fixture（design 08 评测基建）。
 * 具体 fixture 数据属各示例（如 examples/weather/fixtures.ts），不在此内置。
 */
export function replayFetch(
  fixtures: string[]
): (input: string, init?: RequestInit) => Promise<Response> {
  let index = 0
  return async () => {
    const body = fixtures[index] ?? fixtures[fixtures.length - 1] ?? ''
    index += 1
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body + '\n'))
        controller.close()
      }
    })
    return new Response(stream, { status: 200 })
  }
}

/** 轮询等待条件成立，避免依赖固定的 setTimeout 猜渲染时机。 */
export async function waitFor(check: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  if (check()) return
  throw new Error(`waitFor timed out after ${timeoutMs}ms`)
}

/** 用于“确认没有发生某事”的负向断言，给事件循环留出处理时间。 */
export async function settle(ms = 30): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

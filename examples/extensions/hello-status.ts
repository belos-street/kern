/**
 * 示例扩展：演示注册状态栏文本与自定义工具。
 * 用法：
 *   bun run cli -i --extension examples/extensions/hello-status.ts --base-url http://127.0.0.1:1234/v1 --model qwen/qwen4-35b-a3b --no-api-key
 * 状态栏第二行会显示 `hello-ext: ready`，并多出一个 `get_current_time` 工具（/tools 可见）。
 */

import type { ExtensionFactory } from '../../packages/cli/src/extensions/runner.ts'

const extension: ExtensionFactory = (api) => {
  api.setStatus('hello-ext', 'hello-ext: ready')

  api.registerTool({
    name: 'get_current_time',
    label: 'Get Current Time',
    description: '返回当前时间的 ISO 字符串。当用户问现在几点、当前时间是什么时调用。',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false
    },
    execute: async () => ({
      content: [{ type: 'text', text: new Date().toISOString() }],
      details: undefined
    })
  })
}

export default extension

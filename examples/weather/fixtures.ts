/** T0 天气 Agent 录制 fixture：turn1 请求工具，turn2 回填后最终回答，turn3 第二轮追问。 */
const sse = (lines: string[]): string => lines.join('\n')

export const T0_FIXTURES = {
  toolCall: sse([
    'data: {"choices":[{"delta":{"content":"让我查一下杭州的天气。"}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_weather_1","function":{"name":"query_weather","arguments":""}}]}}]}',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"city\\":\\"杭州\\"}"}}]}}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
    'data: {"usage":{"prompt_tokens":20,"completion_tokens":15}}',
    'data: [DONE]'
  ]),
  finalAnswer: sse([
    'data: {"choices":[{"delta":{"content":"杭州今天晴，"}}]}',
    'data: {"choices":[{"delta":{"content":"气温 22°C，东南风 3 级。"}}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    'data: {"usage":{"prompt_tokens":40,"completion_tokens":20}}',
    'data: [DONE]'
  ]),
  secondTurn: sse([
    'data: {"choices":[{"delta":{"content":"明天杭州依旧晴朗，"}}]}',
    'data: {"choices":[{"delta":{"content":"适合外出。"}}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    'data: {"usage":{"prompt_tokens":60,"completion_tokens":18}}',
    'data: [DONE]'
  ])
}

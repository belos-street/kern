# Kern 第一版 · 小白源码教程

面向初学者的图文入门课，按「先跑起来 → 直觉类比 → 逐层读源码 → 动手实验 → 自测」的顺序带你读懂当前第一版。

## 1. 打开 HTML 教程

直接用浏览器打开 [`index.html`](./index.html)（单文件、内嵌样式/脚本/SVG，离线可用，不依赖外部 CDN）：

```bash
open docs/teaching/index.html
```

也可以双击文件在 Finder 中打开。左下角目录支持「单章模式」和「全部展开（方便 Ctrl+F 搜索）」切换。

## 2. 配套示例脚本（已全部实测可运行）

在仓库根目录执行：

| 脚本 | 是否需要网络 / Key | 演示重点 | 运行命令 |
| --- | --- | --- | --- |
| `examples/01-event-stream.ts` | 否（离线 faux） | `EventStream` 流式事件顺序与 `result()` | `bun run docs/teaching/examples/01-event-stream.ts` |
| `examples/02-agent-loop.ts` | 否（离线 faux） | `Agent` + 自定义工具循环 + 11 种 `AgentEvent` | `bun run docs/teaching/examples/02-agent-loop.ts` |
| `examples/03-real-tool-agent.ts` | 需要 `.env` 或本地模型 | 真实模型并行调用自定义天气工具 | `bun run docs/teaching/examples/03-real-tool-agent.ts`（DeepSeek）<br>`bun run docs/teaching/examples/03-real-tool-agent.ts --local`（本地 Qwen） |

示例脚本已纳入根 `tsconfig.json` 的 `include`，会随 `bun run typecheck` 一起类型检查。

# Kern 第一版 · 小白源码教程

面向初学者的图文入门课，按「先跑起来 → 直觉类比 → 逐层读源码 → 动手实验 → 自测」的顺序带你读懂当前第一版。

教程已拆成**多份独立 HTML 页面**，CSS 和交互脚本抽离成公共文件，方便维护和局部修改。

## 目录结构

```text
docs/teaching/
├── index.html                    # 导览首页（学习路线推荐 + 章节卡片入口）
├── 00-quickstart.html            # 第 00 章：先把 Agent 跑起来
├── 01-agent-intuition.html       # 第 01 章：直觉 · Agent 是什么
├── 02-architecture-monorepo.html # 第 02 章：三层地图与 Monorepo
├── 03-ai-package.html            # 第 03 章：第一层 @kern/ai
├── 04-agent-package.html         # 第 04 章：第二层 @kern/agent
├── 05-cli-package.html           # 第 05 章：第三层 @kern/cli
├── 06-exercises.html             # 第 06 章：动手做 4 个实验
├── 07-self-test.html             # 第 07 章：自测问答与下一步
├── style.css                     # 抽离出的公共样式（改颜色 / 排版只改它）
├── teaching.js                   # 抽离出的公共脚本（侧边栏 / 页脚导航 / 代码高亮 / 复制）
└── examples/                     # 配套可运行示例脚本
```

## 1. 打开 HTML 教程

直接用浏览器打开导览页 [`index.html`](./index.html)，再点击章节卡片跳转（纯本地静态页面，离线可用，不依赖外部 CDN）：

```bash
open docs/teaching/index.html
# 或者跳过导览直接打开某一章：
open docs/teaching/04-agent-package.html
```

## 2. 后续修改怎么定位（人或 AI 都适用）

- **改某章的文字 / 代码 / 图**：只编辑对应的 `0X-*.html` 文件（每个文件仅 100～220 行，纯章节内容），不需要打开其它章节。
- **改配色 / 字体 / 卡片 / 排版**：只改 `style.css`。
- **改章节列表标题、侧边栏、上一章/下一章跳转、高亮逻辑**：只改 `teaching.js`（章节目录配置在文件顶部 `CHAPTERS` 数组，按数组顺序自动串联页脚导航）。

## 3. 配套示例脚本（已全部实测可运行）

在仓库根目录执行：

| 脚本 | 是否需要网络 / Key | 演示重点 | 运行命令 |
| --- | --- | --- | --- |
| `examples/01-event-stream.ts` | 否（离线 faux） | `EventStream` 流式事件顺序与 `result()` | `bun run docs/teaching/examples/01-event-stream.ts` |
| `examples/02-agent-loop.ts` | 否（离线 faux） | `Agent` + 自定义工具循环与 `AgentEvent` | `bun run docs/teaching/examples/02-agent-loop.ts` |
| `examples/03-real-tool-agent.ts` | 需要 `.env` 或本地模型 | 真实模型并行调用自定义天气工具 | `bun run docs/teaching/examples/03-real-tool-agent.ts`（DeepSeek）<br>`bun run docs/teaching/examples/03-real-tool-agent.ts --local`（本地 Qwen） |

示例脚本已纳入根 `tsconfig.json` 的 `include`，会随 `bun run typecheck` 一起类型检查。

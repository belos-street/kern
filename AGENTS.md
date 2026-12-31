# AGENTS.md

> 本文件是 Kern 项目的 AI 协作总入口：**只放导航、红线与索引**，长内容一律外链到 `docs/` 与 `.agents/`。
> 维护约定：由人工维护；新增 skill / 规则 / 文档时手动同步下方对应索引表，索引项必须指向真实存在的文件。

## 一、项目介绍

`kern` 是一个**模仿 PI（earendil-works/pi）架构的极简版 coding agent 学习项目**：

- 用 Bun workspaces 组织三层内核 + 外层包：`@kern/ai`（LLM 边界）→ `@kern/agent`（状态与循环）→ `@kern/cli`（harness）+ `@kern/tui`（纯视图）/ `@kern/tools`（可选工具）/ `@kern/mcp`（stdin/stdout MCP 客户端）。
- 目标是逐层对照 PI 源码学习，**保持内核极小、扩展放外层、尽量插件化**。
- 旧 v0.1「钩子管线 + 插件内核」草案已归档在分支 `archive/v0.1-draft`（commit `281546f`），不在 `main` 维护。

## 二、技术栈与包结构

- **运行时**：Bun（当前验证版本 1.4.x），原生运行 `.ts`（带 `.ts` 后缀的相对 import）
- **语言**：TypeScript（`strict`、`noUncheckedIndexedAccess`）
- **Lint / Format**：oxlint / oxfmt（配置见 `.oxfmtrc.jsonc`、`.oxlintrc.json`）
- **代码风格硬约束（写代码必读）**：
  1. **单引号、无分号、禁止行尾逗号（`trailingComma: "none"`）、2 空格缩进**；相对 import **必须显式带 `.ts` 后缀**（如 `./stats-provider.ts`；tsx 带 `.tsx`）；同一模块的 import 合并为一行。
  2. 写完代码后**必须先运行 `bun run format`**，然后运行 `bun run format:check` 确认格式通过。
  3. 完工前必须运行 **`bun run check`**（含 typecheck + lint + format:check + test），**不允许只跑自己新写的 `bun test` 就交差**。
- **测试**：`bun:test`（测试文件就近放在各包 `src/` 下，命名 `*.test.ts`）
- **运行时依赖**：产品内核 **0 个**（HTTP / SSE / JSON Schema 子集校验均手写，不随意引入 npm 运行时依赖）；仅 `@kern/tui` 使用 `ink` + `react`
- **包依赖方向**：`@kern/cli` → `@kern/agent` → `@kern/ai`、`@kern/cli` → `@kern/tui` / `@kern/tools` / `@kern/mcp`（只准向下依赖；`tools` / `mcp` 仅 type import `@kern/agent`）
- **路径别名**：`@kern/ai`、`@kern/agent`、`@kern/cli`、`@kern/tui`、`@kern/tools`、`@kern/mcp`（`tsconfig.json` `paths` 指向 `packages/*/src/index.ts`）

## 三、常用命令

```bash
bun install                     # 安装并链接 workspace 包
bun run check                   # 一键跑 typecheck + lint + format:check + test
bun run typecheck               # tsc --noEmit
bun run lint                    # oxlint packages evals scripts
bun run format                  # oxfmt --write packages evals scripts
bun test packages evals/runner scripts/check-spec-first.test.ts  # 全部测试（415 条 = packages 383 + evals/runner 29 + scripts 3）
bun run test                    # 等价于上一行（见 package.json）

# 运行 CLI（.env 自动加载）
bun run cli -p "<prompt>"                                  # 文本输出（默认用 .env 的 DEFAULT_MODEL）
bun run cli --json -p "<prompt>"                           # JSONL 事件流输出
bun run cli --base-url http://127.0.0.1:1234/v1 --model qwen/qwen4-35b-a3b --no-api-key -p "<prompt>"
bun run cli --list-models --base-url http://127.0.0.1:1234/v1 --no-api-key

# 注册全局 kern 命令（一次）：cd packages/cli && bun link
kern -v                                                    # 版本号
kern -tui                                                  # 默认 .env 模型直接进 TUI
kern -tui --local                                          # 一键切本地 LM Studio（qwen/qwen4-35b-a3b）
kern -tui --choose                                         # 启动时 Radio 选择模型与思考档位（↑↓ / Tab / Enter / Esc）
kern -tui --local --reasoning-effort high                  # 本地模型 + 指定思考档位（off/low/medium/high/xhigh）
kern -tui --base-url http://127.0.0.1:1234/v1 --model qwen/qwen4-35b-a3b --no-api-key  # 显式参数等价写法
```

> 本项目 `AGENTS.md` 的规则（如 spec-first）属于 AI 行为约束；涉及代码改动的任务必须遵守 `packages/` 源码未经确认不得改复杂需求的红线。
>
> **默认协作偏好（本地模型优先）**：对于适合本地模型的切片（纯函数、单个纯 props 组件、小范围修复、1~2 文件且无跨层副作用），默认直接按 `.agents/skills/dogfood-self-evolution` 流程执行——强模型写测试契约与 review/验收，本地模型写实现，**无需用户每次提醒**；红灯任务（跨包生命周期、内核协议、脚手架/依赖变更）仍由强模型直接完成。

## 四、目录结构速览

| 目录 / 文件 | 说明 |
| --- | --- |
| `packages/ai/` | LLM 边界：类型、事件流、`Models`、JSON Schema 校验、OpenAI-compatible / faux Provider |
| `packages/agent/` | 内核：`Agent`、`agentLoop` / `runAgentLoop`、`AgentEvent`、队列与工具执行 |
| `packages/cli/` | harness：`SessionManager`、核心 4 工具 + 可选工具组合、Skills、MCP 接线、`system-prompt`、`AgentSession`、print/JSON、TUI 控制器、CLI、`.env` |
| `packages/tui/` | React Ink 纯视图组件（聊天/Markdown/confirm/输入/状态栏/选择器） |
| `packages/tools/` | `@kern/tools` 可选工具：`glob` / `ls` / `grep` / `web_fetch` / `todo_write` |
| `packages/mcp/` | `@kern/mcp` 极简 stdio JSON-RPC 客户端与 `AgentTool` 适配 |
| `evals/` | KernBench 能力评测集（不是 workspace 包） |
| `docs/` | **唯一项目文档目录**（不要用 `doc/`）：架构、教学 HTML、升级路线、变更记录与模板 |
| `.agents/` | AI 协作体系：`rules/`（行为规则）/ `workflows/`（流程）/ `skills/`（通用技能）/ `memory/decisions.md` |
| `scripts/` | 工程辅助脚本（如 `check-spec-first.mjs`） |
| `.githooks/` | git 钩子（可选，需执行 `git config core.hooksPath .githooks` 启用） |

## 五、技能导航（`.agents/skills/`）

| 技能 | 入口文件 | 何时使用 | 来源 |
| --- | --- | --- | --- |
| `dogfood-self-evolution` | [SKILL.md](.agents/skills/dogfood-self-evolution/SKILL.md) | 适合本地模型的纯函数 / 单组件 / 小修复切片**默认优先使用**（无需用户每次提醒）；或用户要求用 dogfooding / 自举 / 自改进 / 自进化模式开发 Kern，或本地模型写实现 + 强模型 review 时（含 `scripts/run-dogfood.ts` 派活脚本） | 项目自建（人工维护） |
| `belos-street` | [skill.md](.agents/skills/belos-street/skill.md) | 写代码、写测试、review、提交、写教学文档前查对应 reference | grimoire |
| `grill-me` | [SKILL.md](.agents/skills/grill-me/SKILL.md) | 需求模糊、边界不清时做分层需求澄清 | grimoire |
| `ai-collab-system-bootstrap` | [skill.md](.agents/skills/ai-collab-system-bootstrap/skill.md) | 维护或向其他项目复制这套 AI 协作体系时 | grimoire |

> 技能管理工具：本机 `skill-kit`（grimoire）只管理 `.agents/skills/.grimoire.json` 清单内的 4 个技能（同步用 `PYTHONPATH=<skill-kit路径> python3 -m grimoire add <name> --to .agents/skills --json`），不会触碰 `dogfood-self-evolution` 这个本项目原生自建技能。
> grimoire 安装的通用技能保持跨项目可复用；`dogfood-self-evolution` 是刻意保留在仓库内的项目自进化工作流技能，与本项目红线配套。

## 六、规则索引（`.agents/rules/`，均 alwaysApply）

| 规则 | 作用 |
| --- | --- |
| [layer-boundaries.md](.agents/rules/layer-boundaries.md) | **项目专属红线**：三层单向依赖、内核不加插件注册表、文档统一在 `docs/`、协议变更同步文档 |
| [project_rules.md](.agents/rules/project_rules.md) | 代码与教学文档规范总纲：指向 `belos-street` 代码规范与 `doc-writing-guidelines` |
| [spec-first.md](.agents/rules/spec-first.md) | 复杂需求（3+ 代码文件 / 跨包 / 改协议或循环）先写三层文档到 `docs/changes/<change-id>/` 并停下等确认 |
| [workflow-guide.md](.agents/rules/workflow-guide.md) | 意图 → 工作流路由表，指定不同任务走哪个 workflow |
| [verification.md](.agents/rules/verification.md) | 完工前自检与留痕（typecheck / lint / test 摘要 + 真实冒烟说明 + 测试豁免条款 + 密钥安全） |
| [memory.md](.agents/rules/memory.md) | 重要决策自动追加到 `decisions.md`（编号递增、只追加不覆盖）+ 复盘三问 |
| [git-commit-message.md](.agents/rules/git-commit-message.md) | Conventional Commits + 中文描述 + 复杂提交带 change-id + 严禁提交 `.env` |

## 七、承接需求的标准流程

| 请求类型 | 工作流 | 关键闸门 |
| --- | --- | --- |
| 新功能 / 新工具 / 新 Provider / 新包 / 新扩展 | [feature-development](.agents/workflows/feature-development.md) | 复杂需求先出三层文档等确认；扩展优先放外层不污染内核 |
| 报障 / 缺陷 / 行为不符 | [bug-fix](.agents/workflows/bug-fix.md) | 先复现 + 回归测试；最小修复；全量测试防连带回归 |
| 紧急故障 / 密钥泄漏 / 数据损坏风险 | [hotfix](.agents/workflows/hotfix.md) | 最小止血；事后补三层文档与回归测试 |
| 结构调整 / 包拆分 / 重构 | [refactor](.agents/workflows/refactor.md) | 必走三层文档；`git mv` 保历史；行为不变、分步迁移 |

## 八、项目文档索引（`docs/`）

### 当前架构事实

| 文档 | 内容 |
| --- | --- |
| [architecture.md](docs/architecture.md)（含 [architecture.svg](docs/assets/architecture.svg)） | 三层契约、事件流、循环与工具执行细节、monorepo 结构、与 PI 逐文件对照 |

### 学习与教学

| 文档 | 内容 |
| --- | --- |
| [teaching/index.html](docs/teaching/index.html) | 面向小白的 HTML 图文教程导览页（多分页：各章 `0X-*.html` 独立、样式 `style.css`、脚本 `teaching.js`） |
| `docs/teaching/examples/` | 教程配套的可直接运行示例脚本（`bun run docs/teaching/examples/<name>.ts`） |

### 升级路线（后续功能规划）

| 文档 | 内容 |
| --- | --- |
| [upgrade/README.md](docs/upgrade/README.md) | 升级路线总览、优先级与插件化原则（哪些改动绝不能进 `ai` / `agent`） |
| [upgrade/outline.md](docs/upgrade/outline.md) | 后续升级总大纲：功能清单、对应详细文档、当前状态 / 缺口与推进顺序 |
| [upgrade/plugin-system.md](docs/upgrade/plugin-system.md) | 插件 / 扩展系统设计方案（宿主在 `cli`，组合 hooks + 订阅事件，不污染内核） |
| [upgrade/tui.md](docs/upgrade/tui.md) | TUI 与交互模式升级方案（新增 `packages/tui` 包） |
| [upgrade/session-compaction.md](docs/upgrade/session-compaction.md) | 会话树分支 / fork / compaction 压缩演进方案 |
| [upgrade/more-features.md](docs/upgrade/more-features.md) | 其它常用功能：扩展工具包、MCP、审批、skills、第二 Provider、RPC 等 |
| [upgrade/p3-breakdown.md](docs/upgrade/p3-breakdown.md) | P3 冻结项细分工作包：A1~A8 扩展 / B1~B8 工具与 Skills / C1~C4 MCP / D1~D3 RPC-SDK / E1~E3 TUI（依赖、规模、验收） |
| [upgrade/not-doing.md](docs/upgrade/not-doing.md) | 个人学习定位下明确不做 / 暂缓的企业级功能清单：作用、企业级理由、我们不做理由与重新考虑条件 |
| [upgrade/release-1.0.md](docs/upgrade/release-1.0.md) | Kern 1.0 发布范围、当前进度、必须完成 / 可选加分 / 明确不进 1.0 与发布检查清单 |

### 变更与模板

| 文档 | 内容 |
| --- | --- |
| [changes/README.md](docs/changes/README.md) | change-id 目录归档约定与机器校验启用说明 |
| `docs/templates/change/` | 三层变更文档模板：[proposal](docs/templates/change/proposal.md) / [design](docs/templates/change/design.md) / [tasks](docs/templates/change/tasks.md) |

## 九、决策记录

| 文档 | 内容 |
| --- | --- |
| [decisions.md](.agents/memory/decisions.md) | 已敲定的长期技术与流程决策（D1 起），承接任务前必读 |

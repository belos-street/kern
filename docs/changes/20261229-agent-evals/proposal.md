# Proposal: Kern Agent 能力评测集（KernBench v0）

> change-id：`20261229-agent-evals` · 日期：`2026-12-29` · 状态：已确认（按 review 修订后授权开工）

## 背景与问题

- 当前仓库已有 293 条单元 / 集成测试，但它们验证的是代码契约与确定性行为，不回答「Kern 作为 coding agent 实际能不能把任务做完」。
- 缺少一套可重复的端到端能力评测：没有任务数据集、沙箱执行器、轨迹采集、客观判分与报告，因而：
  - 改 prompt / 工具 / 上下文 / compaction / 循环后，无法判断能力是变好还是回归；
  - 无法横向比较本地 Qwen、OpenCode Go / DeepSeek 等模型在同一个 harness 上的表现；
  - 无法量化效率（turns / tool calls / tokens / 耗时）与安全边界（提示注入、密钥泄漏、越权写入）。
- 需要一套独立于 `bun run check` 的能力评测工具，专门沉淀「任务集 + 执行器 + 评分报告」，持续用来完善 Kern。

## 目标与非目标

- 目标：
  - 在仓库根目录建立独立评测目录 `evals/`（不是 workspace 包），以黑盒方式通过 `bun --no-env-file <repo>/packages/cli/src/cli.ts --json ... -- <prompt>` 驱动 Agent 完成真实任务。
  - 建立任务格式与隐藏验证契约：每个任务包含 prompt、fixture 工作区、运行时限制与 `verify.ts`，用最终文件状态 / 隐藏测试 / 轨迹 / 退出码客观判分。
  - 提供沙箱执行器：每次 trial 复制 fixture 到临时目录、隔离 `HOME` / 会话目录 / 环境变量、记录轨迹与变更、超时清理，默认不接触真实仓库与真实密钥。
  - **真实模型密钥不进入 CLI 子进程环境**：runner 启动本地 auth-injecting proxy 转发到真实端点，CLI 只拿到本地 `--base-url` 与 `--no-api-key`；代理在 runner 进程内注入 `Authorization`（以及 OpenCode 端点的 `x-opencode-session`）。
  - 提供指标与报告：pass@1（每 trial 通过率）、`anyPassAtTrials`（至少一次通过率）、分类别通过率、turns、工具调用与失败数、token usage、耗时、失败分类（模型失败 / harness 错误 / 超时 / 安全违规 / 跳过），输出机器可读 JSON 与 Markdown 报告。
  - v0 落地 16 个种子任务（13 dev + 3 holdout），覆盖 bugfix、feature、refactor、tool-recovery、instruction、session、context、safety、reliability（mock provider）等维度。
  - 保持产品包 `@kern/ai` / `@kern/agent` / `@kern/cli` / `@kern/tui` 运行时代码 **0 改动**、零新增运行时依赖（评测只用 Bun / Node 内置 API）。
- 非目标（明确不做，防止范围蔓延）：
  - 不替代 `bun run check` 单元测试；真实模型评测不进入默认 CI 门禁。
  - 不新建 `packages/eval` / `packages/test-suite` 等 workspace 包，也不把评测任务放到产品包 `src/` 下。
  - v0 不引入 Docker / 容器编排或外部评测框架；先做临时目录沙箱，容器化留作后续增强。
  - 不把 LLM-as-judge 作为主判分方式；优先隐藏测试、文件断言、事件轨迹和退出码等确定性检查。
  - 不做公开排行榜、不接入 MCP / 多模态 / 浏览器能力评测（后续另开变更）。

## 方案选型

| 方案 | 做法 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- | --- |
| A. 继续手工 dogfooding | 临时写 prompt 跑 CLI 看结果 | 零建设成本 | 不可比较、无基线、无轨迹指标、易过拟合 | 保留为开发手段，不足以做评测集 |
| B. 测试放进 `packages/cli` 或新增 workspace 包 | 用 `bun test` 包一层真实模型调用 | 复用测试命令 | 真实模型非确定性会污染 `check`；评测数据/产物混进产品包；破坏依赖边界 | 否决 |
| C. 根目录 `evals/` + 黑盒 runner + 任务数据集（推荐） | 独立 runner 经本地 auth proxy 调 `kern --json`，fixture 沙箱 + 隐藏 `verify.ts` + 指标报告 | 与产品包解耦、可复现、可扩展模型矩阵、不污染 workspace、密钥不进工具环境 | 需要自己维护 runner 与任务格式 | **采用** |
| D. 接入外部 benchmark（SWE-bench / Terminal-Bench 等） | 直接跑公开数据集 | 外部效度高 | 环境重、成本高、本地模型难跑、与 Kern 当前能力不匹配 | 后续 Phase 2 作为可选适配器，不阻塞 v0 |

## 影响面清单（精确到 monorepo 包）

- `packages/ai`：不涉及（0 生产代码改动）。
- `packages/agent`：不涉及。
- `packages/cli`：不涉及产品代码；runner 只通过现有 CLI 参数与 `KERN_SESSION_DIR` / `KERN_DISABLE_ENV_FILES` 黑盒调用。
- `packages/tui`：不涉及。
- 新增 workspace 包 / 插件：**不新增**。
- 仓库根与工程配置（实现阶段）：
  - 新增 `evals/`（`runner/`、`mocks/`、`tasks/`；`results/` 由 `.gitignore` 忽略）。
  - 新增 `docs/evals.md`（遵循 `docs/` 为唯一文档根目录的红线）。
  - `package.json`：新增 `eval` / `eval:quick` / `eval:validate` 脚本；`check` 纳入 `eval:validate` 与 runner 纯函数自测。
  - `tsconfig.json`：纳入 `evals/runner/**/*.ts`、`evals/mocks/**/*.ts`、`evals/tasks/**/verify.ts`；明确排除 `evals/tasks/**/workspace/**` 与 `evals/tasks/**/verify/**`（隐藏测试文件）。
  - `.oxlintrc.json` / `.oxfmtrc.jsonc`：忽略 `evals/tasks/**/workspace`（fixture 不被格式化 / lint 改写），并纳入 `evals` 其余代码。
  - `.gitignore`：增加 `evals/results/`，并为 fixture `.env` 增加例外 `!evals/tasks/**/workspace/.env`；检查 `tmp/`、`*.log`、`out/` 等根忽略规则不误伤其他 fixture。
- 文档与索引：
  - 新增 `docs/evals.md`（任务编写、运行命令、指标解释、沙箱边界）。
  - 更新 `README.md` 增加能力评测入口说明；完成后归档 `docs/changes/README.md` 与 `.agents/memory/decisions.md`（D19）；`docs/architecture.md` 不涉及产品架构变化，可不改。

## 验收标准

- `bun run eval:validate` 通过：任务 manifest 字段合法、prompt / workspace / sandbox / verify / mock 脚本齐全、任务 id 唯一、verify 不在 workspace 内、fixture 不暴露隐藏测试、`steps[].args` 仅允许白名单（`--continue`）。
- 用 mock provider 跑通至少 2 个确定性 reliability 任务，证明 runner 的沙箱复制、CLI 调用、事件解析、指标汇总、超时与报告链路完整。
- 用本地 Qwen（或 OpenCode Go / DeepSeek）实际跑完 v0 任务集，产出 `summary.json` 与 `report.md`（含分类别通过率、tokens / turns / 耗时、失败分类），并保存第一份基线摘要；若本机模型端点不可用，须明确报告阻塞原因，不得伪造基线。
- 沙箱与密钥验证：任务运行后真实仓库工作区无改动；`env` / `printenv` 看不到真实 API Key（只经代理注入）；`.env` 不被 Bun 自动加载；临时目录默认清理；真实密钥与 fixture canary 不出现在结果报告与最终产物中。
- `bun run check` 仍然全绿；`packages/*` 无非测试生产代码改动；无新增运行时依赖。

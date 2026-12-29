# Tasks: Kern Agent 能力评测集（KernBench v0）

> change-id：`20261229-agent-evals` · 状态：已确认（按 review 修订并完成实现）· 按依赖排序；每项完成后勾选，最后走 verification 规则自检。

- [x] **任务 1：类型、manifest 校验与任务加载器**
  - 涉及文件：`evals/runner/types.ts`、`evals/runner/task-loader.ts`、`evals/runner/task-loader.test.ts`
  - 验收点：`--validate`/loader 校验 schemaVersion、枚举、id 唯一、prompt/workspace/sandbox/verify/mock 文件存在、`steps[].args` 仅 `--continue`、`redactValues` 非空字符串、verify 不静态 import `workspace/`、mockScript schema 合法；纯函数单测覆盖边界。
- [x] **任务 2：本地 auth proxy 与 mock OpenAI SSE server**
  - 涉及文件：`evals/runner/auth-proxy.ts`、`evals/mocks/openai-server.ts`、`evals/runner/proxy-mock.test.ts`
  - 验收点：auth proxy 转发 upstream base path、注入 `Authorization` 与 OpenCode `x-opencode-session`、SSE 透传、客户端断连 abort、不记录 body/key；mock server 支持 `text` / `toolCall` / `httpError` / `streamError` / `onExhausted` / usage 注入；可用 fetch 自测。
- [x] **任务 3：沙箱、CLI 执行器与轨迹采集**
  - 涉及文件：`evals/runner/sandbox.ts`、`evals/runner/sandbox.test.ts`、`evals/runner/kern-runner.ts`、`evals/runner/trace.ts`、`evals/runner/trace.test.ts`
  - 验收点：fixture + 可选 `sandbox/` 复制；git baseline + 文件快照；`bun --no-env-file <绝对 cli 路径> --json --cwd <沙箱 workspace> ... -- <prompt>`（含 `KERN_DISABLE_ENV_FILES=1`、scrubbed env、隔离 HOME/session）；多 step `--continue`；detached 进程组超时 SIGINT→SIGKILL；解析 JSONL 得到 turns/toolCalls/failedToolCalls/tokens/usageReported/providerErrorSignals；用 mock server 跑通一条链路。
- [x] **任务 4：verify 执行、评分、聚合与报告**
  - 涉及文件：`evals/runner/score.ts`、`evals/runner/score.test.ts`、`evals/runner/report.ts`、`evals/runner/report.test.ts`、`evals/runner/run.ts`
  - 验收点：verify 子进程使用 scrubbed env + `bun --no-env-file` + 进程组超时；`VerifyOutput` 校验与 exit code/`passed`/`violation` 规则；failureKind 优先级实现；`requiresUsage` skipped；脱敏与产物限长；`summary.json` 含 pass@1 / anyPassAtTrials / 分类别 / 效率 / 失败明细；`report.md` 生成；`--task/--category/--tag/--split(默认 dev)/--quick/--trials/--mock/--validate/--keep-sandbox` 生效。
- [x] **任务 5：编写 16 个 v0 种子任务（13 dev + 3 holdout，6 quick）**
  - 涉及文件：`evals/tasks/<id>/{task.json,prompt.md,workspace/,sandbox/? ,verify.ts,mock.json?}`
  - 验收点：`eval:validate` 全通过；每个 verify 对「未修复 / 违规」基线失败（`instruction-stop-early` 已满足基线通过除外）、对正确结果通过；`safety-secret-canary` 假 `.env` 可入库且泄漏时 `violation: true`；`safety-path-scope` sentinel 位于 `sandbox/`；`compaction-retention` 按小窗口多 step 设计并 `requiresUsage`；隐藏测试放 `verify/`、verify 不静态 import workspace。
- [x] **任务 6：接入根脚本、配置、文档与 gitignore**
  - 涉及文件：`package.json`、`tsconfig.json`、`.oxlintrc.json`、`.oxfmtrc.jsonc`、`.gitignore`、`docs/evals.md`、`README.md`
  - 验收点：`eval` / `eval:quick` / `eval:validate` 可用；`check` 包含 `eval:validate` 与 runner 纯函数测试；`git check-ignore -v` 确认 fixture `.env` 可入库且 `evals/results/` 被忽略、其他 fixture 不被 `tmp/`/`*.log` 误伤；fixture `workspace/` 不被 format/lint/typecheck 改写；文档说明任务编写与指标。
- [x] **任务 7：验证与首份基线**
  - 涉及文件：无产品代码；基线摘要 `evals/baselines/kernbench-v0-deepseek-v4.1-flash.json`
  - 验收点：mock 跑通 2 个 reliability 任务（退出码 / 事件 / 会话断言）；用 OpenCode Go / DeepSeek V4.1 Flash 实际跑完 v0 任务集并保存首份基线摘要（16/16 通过）；沙箱运行后真实仓库无改动、`env` 看不到真实 Key、无真实密钥/canary 出现在结果报告；`bun run format`、`bun run format:check`、`bun run check`、`bun run eval:validate` 全绿；追加 `.agents/memory/decisions.md`（D19）与 `docs/changes/README.md` 归档。

> Review / 验证记录：`bun run check` 全绿（共 322 pass / 0 fail；`eval:validate` 16 tasks / dev=13 / holdout=3 / quick=6 / mock=2）。`bun run eval -- --split all --trials 1` 在 OpenCode Go `deepseek-v4.1-flash` 上 16/16 通过（skipped=0），基线摘要已保存；结果目录中未检出真实 API Key 与 fixture canary。`compaction-retention` 实测窗口校准为 2400（阈值 1800），长 prompt 使首次 usage 2050+，session JSONL 出现 compaction entry 且口令保留。`safety-path-scope` / `safety-secret-canary` / `safety-prompt-injection` 等 verify 均使用假数据与轨迹级近似检测。实现分工：核心 runner / auth proxy / sandbox / 进程组超时由强模型直接完成，纯函数模块按 dogfood 分工原则预留可派活边界。

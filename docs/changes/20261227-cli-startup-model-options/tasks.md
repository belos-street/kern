# Tasks: 启动时模型切换与思考参数（CLI / TUI）

> change-id：`20261227-cli-startup-model-options` · 按依赖排序；每项完成后勾选，最后走 verification 规则自检。

- [x] **任务 1：AI 层思考强度透传**
  - 涉及包与文件：`packages/ai/src/types.ts`、`providers/openai-compatible.ts`、`providers/openai-compatible.test.ts`
  - 验收点：`StreamOptions.reasoningEffort` 类型与 Provider 请求体映射；单测覆盖有值写入 `reasoning_effort`、未设置不写入
- [x] **任务 2：CLI 启动参数 `--local` 与 `--reasoning-effort`**
  - 涉及包与文件：`packages/cli/src/cli.ts`、`model-config.ts`、对应测试
  - 验收点：纯函数解析与优先级单测全绿；`--local` 不读 `OPENAI_API_KEY`；`KERN_REASONING_EFFORT` 与 CLI 参数优先级正确；`streamFn` 注入档位
- [x] **任务 3：TUI 状态栏思考档位展示**
  - 涉及包与文件：`packages/tui/src/types.ts`、`components/status-footer.tsx`、`status-footer.test.tsx`、`packages/cli/src/interactive/controller.ts`、`controller.test.ts`、`modes/interactive-mode.ts`
  - 验收点：未设置档位时布局不变；设置时第二行显示 `思考 <level>`；controller 透传单测通过
- [x] **任务 4：文档、验收与 PTY 验证**
  - 涉及文件：`README.md`、`docs/architecture.md`、`AGENTS.md`、`docs/changes/README.md`
  - 验收点：`bun run format`、`bun run format:check`、`bun run check` 全绿；真实 PTY 验证 `kern -tui --local`、`--reasoning-effort high/off` 状态栏与请求体；测试临时文件清理

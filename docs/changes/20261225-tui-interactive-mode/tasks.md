# Tasks: 交互 TUI 与最小扩展运行时

> change-id：`20261225-tui-interactive-mode` · 按依赖排序；每项完成后勾选，最后走 verification 规则自检。

- [x] **任务 0：建立 dogfooding 分支与护栏**
  - 涉及包与文件：`feat/tui-dogfood` 分支、`packages/cli/src/cli.ts`（`--max-turns`、`SIGINT`、`--cwd` 校验）
  - 验收点：`bun run check` 基线全绿；`--max-turns` 死循环刹车测试通过
- [x] **任务 1：统计纯函数（dogfooding T1）**
  - 涉及包与文件：`packages/cli/src/interactive/stats-provider.ts` + `.test.ts`
  - 验收点：Token 格式化、缓存命中率（无数据返回 `null`）、上下文占比边界测试全过
- [x] **任务 2：事件归约器（dogfooding T2）**
  - 涉及包与文件：`packages/cli/src/interactive/adapter.ts` + `.test.ts`
  - 验收点：thinking/text/tool 块不可变归约、并行工具乱序保持源顺序、深冻结不抛错
- [x] **任务 3：`@kern/tui` 脚手架与视图组件（dogfooding T3/T5）**
  - 涉及包与文件：`packages/tui/package.json`、`packages/tui/src/components/{thinking-block,status-footer,editor-input}.tsx` 与测试、`tsconfig.json`
  - 验收点：`bun test packages/tui` 全过；`bun run typecheck` 通过
- [x] **任务 4：最小扩展运行时（dogfooding T4）**
  - 涉及包与文件：`packages/cli/src/extensions/{runner,loader}.ts` + 测试、`examples/extensions/hello-status.ts`
  - 验收点：工具聚合 / beforeToolCall 短路 / setStatus 排序与 onChange；扩展加载与目录发现测试全过
- [x] **任务 5：交互控制器与 TUI 集成（强模型 T6）**
  - 涉及包与文件：`packages/cli/src/interactive/controller.ts`、`packages/cli/src/modes/interactive-mode.ts`、`packages/cli/src/cli.ts`、`packages/tui/src/components/{app,chat-view}.tsx`、`packages/tui/src/mount.ts`
  - 验收点：控制器单测、App 组件测试、CLI 端到端（扩展拦截、非 TTY 回落）全过
- [x] **任务 6：Spinner 加载动画（零依赖）**
  - 涉及包与文件：`packages/tui/src/components/spinner.tsx` + `spinner.test.tsx`，接入 `components/app.tsx` 状态行与 `components/chat-view.tsx` 运行中工具卡片
  - 验收点：组件测试验证帧轮播；真实 PTY 观察到多帧盲文动画
- [x] **任务 7：真实 PTY 端到端验收（T7）**
  - 涉及文件：本地 Qwen + `examples/extensions/hello-status.ts`
  - 验收点：状态栏显示模型名 / `CH—` / `hello-ext: ready`；`/plugins` 面板与 Esc；调用 `get_current_time` 显示工具卡片；`/exit` 退出码 `0`
- [x] **任务 8：规范收尾（按 review 修正）**
  - 涉及文件：全部 TUI 组件与测试改为 kebab-case 命名；抽取 `editor-input-reducer.ts` 纯函数与单测；import 顺序、魔法数字常量、Props 类型收敛、测试 `waitFor` 轮询；补本目录三层变更文档并同步 `docs/architecture.md` / `README.md`
  - 验收点：`bun run check` 全绿（173 条测试通过）；文件命名符合 `belos-street`；`docs/changes/` 归档可追溯

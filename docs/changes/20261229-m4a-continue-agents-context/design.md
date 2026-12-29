# Design: M4a 会话实用化（`--continue` 与向上查找 `AGENTS.md`）

> change-id：`20261229-m4a-continue-agents-context` · 日期：`2026-12-29`

## 技术设计

### 1. `AGENTS.md` 向上收集（`packages/cli/src/system-prompt.ts`）

`loadContextFiles(cwd)`：

1. `current = resolve(cwd)`；循环直到文件系统根：
   - 检查 `join(current, 'AGENTS.md')`；存在且为普通文件则读取，`trim()` 后非空则记录 `{ path, content }`。
   - `parent = dirname(current)`；若 `parent === current`（到根）结束，否则 `current = parent`。
2. 记录顺序是从 cwd 向上（子→父），返回前 `reverse()` 成「根目录 → … → cwd」。
3. 空文件/非普通文件跳过；读取异常让错误抛出（与现状一致）；`buildSystemPrompt` 已有 `contextFiles` 数组渲染与覆盖逻辑，不改。

### 2. `--continue`（`packages/cli/src/cli.ts` + `help.ts`）

- `CliArgs` 增加 `continueSession: boolean`，默认 `false`；`parseArgs` 支持 `-c` / `--continue`。
- 主流程在打开 session 前处理：
  - 若 `args.session && args.continueSession`：stderr 输出 `Error: --continue 与 --session 不能同时使用。`，返回 1。
  - `--session` 行为保持不变（`SessionManager.open(resolve(args.session))`，cwd 默认取 header.cwd）。
  - cwd 解析：`args.cwd ? resolve(args.cwd) : sessionManager ? sessionManager.header.cwd : process.cwd()`；校验存在且为目录（保持原错误文案）。
  - 若 `args.continueSession && !sessionManager`：
    - `SessionManager.list(cwd, { onInvalid: (file, error) => stderr 写 Warning: 跳过损坏的会话文件 <file>: <message> })`。
    - 按顺序尝试 `SessionManager.open(item.file)`，成功即用；抛错则 stderr 写同样 Warning 并继续下一个。
    - 全部失败/无结果：stderr 输出 `未找到当前目录的历史会话，已新建会话。`，然后 `SessionManager.create(cwd)`。
    - 最终 `resolvedSessionManager = sessionManager ?? SessionManager.create(cwd)`。
- `help.ts` 在 `--session` 附近增加选项说明：
  `-c, --continue            Resume the most recent session for the current directory`（renderHelp 自动着色）。

### 3. 测试契约

- `system-prompt.test.ts`：多级 `AGENTS.md` 收集与顺序、空文件忽略、`buildSystemPrompt` 多块渲染。
- `cli.test.ts`：
  - `parseArgs(['-c', ...])` / `parseArgs(['--continue', ...])` 得到 `continueSession: true`，默认 `false`。
  - `--help` 含 `--continue`。
  - `--continue` + `--session` 报错退出 1。
  - 首次运行建立会话，第二次 `--continue` 复用同一文件，mock server 收到第二轮请求包含首轮 user/assistant + 新 user。
  - 无历史会话时新建并提示；损坏最新文件被跳过并提示，回退到旧会话。
  - `--cwd` 显式指定时按该目录查找会话。

## 层边界符合性说明

- 依赖方向 `cli → agent → ai` 不变；`@kern/ai` / `@kern/agent` 零改动；无新增依赖。
- 新增 `AgentLoopConfig` 字段：无。

## 涉及文件清单

- 修改：`packages/cli/src/system-prompt.ts`、`packages/cli/src/system-prompt.test.ts`、`packages/cli/src/cli.ts`、`packages/cli/src/help.ts`、`packages/cli/src/cli.test.ts`、`README.md`、`docs/architecture.md`、`docs/upgrade/outline.md`、`docs/upgrade/README.md`、`docs/changes/README.md`、`.agents/memory/decisions.md`。
- 新增：`docs/changes/20261229-m4a-continue-agents-context/{proposal,design,tasks}.md`。
- 删除：无。

## 风险与已知坑

- `SessionManager.list` 只校验 header，文件尾部损坏要由 `open` 的 try/catch 兜底跳过；stderr 告警文案统一为 `Warning: 跳过损坏的会话文件 ...`。
- 无历史会话的提示会出现在 stderr；测试应只断言包含关键中文串，不锁死整行。
- 向上查找可能读到测试临时目录之外的 `AGENTS.md`（本机祖先目录）；单元测试使用独立 mkdtemp 目录即可，测试断言只检查自己创建的文件路径存在。
- **信任与体量风险（v1 刻意简化）**：查找会一直走到文件系统根，可能读取 `$HOME/AGENTS.md` 或 `/AGENTS.md`；注入内容不转义（含 `</project_instructions>` 会被原样渲染）且无 token/大小上限。应只在本机可信目录使用；后续可加 git root 边界、大小截断或 XML 转义。

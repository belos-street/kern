---
name: dogfood-self-evolution
description: 用 dogfooding 自举方式自进化 Kern（强模型写测试契约、本地模型写小实现、强模型 review 并回填规则到 Kern）。默认用于适合本地模型的纯函数 / 单组件 / 小修复切片（无需用户每次提醒）；Use when 用户要求自举开发、dogfooding、自改进、自进化，或让本地模型给 Kern 写功能并由强模型把关。Do not use for 纯讨论或红灯跨层任务。
---

# Dogfooding 自进化工作流（Kern 专属）

用 Kern 自己驱动本地模型给 Kern 写新功能，强模型把关契约、测试与 review，并在每轮结束把暴露出的 harness 缺陷回填进仓库。本流程来自 TUI 全模块自举的实测数据（`docs/upgrade/tui.md` 第九节）。

## 一、分工铁律（不要退化成本地模型全包）

实测证据：本地模型全包「写实现 + 写 400 行测试」时，在严格 TS 类型（跨包 import 归属、`noUncheckedIndexedAccess`）上烧掉 28.7 万 input token 死循环；改为「强模型写测试、本地只写实现」后，3 组模块连续一次过、总 token 只占前者的 38%。

| 工作项 | 谁来做 |
| --- | --- |
| 切片接口签名 / Props 契约 / 边界预期表 | 强模型（当前 AI 助手） |
| **测试文件（`.test.ts` / `.test.tsx`）** | **强模型写，且自身必须通过 `tsc` 严格检查** |
| 简单切片实现（`.ts` / `.tsx`） | 本地模型（通过 `scripts/run-dogfood.ts` 派活） |
| 跨层生命周期、异步闭包、控制器、集成接线、改 tsconfig 与装依赖 | 强模型直接写，**不要派给本地模型** |
| Review diff、边界修正、规则回填 | 强模型 |

### 切片红绿灯（先判断再派活）

- **绿灯（派本地模型写实现，强模型给测试）**：纯函数（统计/格式化）、单个纯 props UI 组件、无文件 IO 的内存注册表/聚合类。特征：1～2 个新文件、无跨层副作用、测试能 100% 判定对错。
- **黄灯（小切口定点修复）**：给本地模型贴精确编译/测试报错，限定改几行修复；或按边界点补一个纯函数分支。
- **红灯（直接强模型写，不 dogfood）**：跨包事件订阅与清理、React 异步闭包生命周期、修改 `agent` / `ai` 内核协议、包脚手架与依赖变更。硬让本地模型跑红灯任务会浪费数倍时间与 token。

## 二、标准七步闭环

> **模型端点（本项目默认）**：`.env` 默认走 OpenCode Go（`KERN_BASE_URL=https://opencode.ai/inference/go/openai/v1`、`KERN_MODEL=deepseek-v4.1-flash`、`OPENCODE_API_KEY=oc_sk_...`）。`run-dogfood.ts` 会优先读取 `$KERN_BASE_URL` / `$KERN_MODEL`，因此默认即可派活；需要本地 LM Studio 时显式传 `--base-url http://127.0.0.1:1234/v1 --model qwen/qwen4-35b-a3b --no-api-key`。OpenCode Go 外部客户端必须带 `x-opencode-session`（CLI 已按会话自动发送）与 `User-Agent`，缺少会返回 HTTP 400。

### 0. 安全与基线检查

- 确认在独立分支（禁止直接在 `main` 上让本地模型试错）：`git checkout -b feat/dogfood-<主题>`，且 `git status` 干净。
- 跑 `bun run check` 确认基线全绿（Kern 的 `check` 已含 `format:check`）。
- 确认本地模型端点可用（LM Studio 默认 `http://127.0.0.1:1234/v1`）。可跑 `bun run cli --list-models --base-url http://127.0.0.1:1234/v1 --no-api-key` 验证。
- 本地 Qwen 服务（LM Studio `qwen/qwen4-35b-a3b`，2026-12-26 实测）：
  - 加载：服务未起时先 `~/.lmstudio/bin/lms server start`，再 `~/.lmstudio/bin/lms load qwen/qwen4-35b-a3b -y`；用 `~/.lmstudio/bin/lms ps` 或 `curl -s http://127.0.0.1:1234/api/v0/models` 核对 `loaded_context_length`。
  - 上下文：模型上限 1,048,576（1M），但本地保存的该模型默认加载配置（`~/.lmstudio/.internal/user-concrete-model-default-config/qwen/qwen4-35b-a3b.json`）是 `contextLength = 498779`（约 487K），**不是 128K**；64GB 机器上 `-c 1048576` 会被 LM Studio high 资源护栏拦截，保持默认 498K 即可。
  - 思考档位：Qwen4 支持 `low / high / xhigh / off`（LM Studio 另有 `on`），**不支持 `medium`**（传 `medium` 会告警并退回 `on`）；默认 `on` 即模板 `high`（三档中间档），dogfood 直接用默认即可。
  - Kern CLI 会优先读取 `--context-window` / `KERN_CONTEXT_WINDOW`；未显式指定时对 localhost 端点自动探测 LM Studio `GET /api/v0/models` 的 `loaded_context_length`，非本地模型查内置模型表（如 `deepseek-flash` → `1048576`），都读不到才回退 `128000`；因此 TUI 状态栏会显示实际上下文（当前本地 498779 → `/499k`，`deepseek-flash` → `/1049k`）。
  - 手动调试本地模型可用 `kern -tui --local`（等价显式 `--base-url/--model/--no-api-key`）或 `kern -tui --choose` 用 Radio 选择页选模型/档位；思考档位也可用 `--reasoning-effort off|low|medium|high|xhigh`（Qwen4 无 medium，默认 high），dogfood 派活脚本仍显式传参。
- 重要：如需派活文件的 git 边界干净，先把强模型写好的测试契约提交掉，本地模型跑完 `git status` 就只显示它的产出。

### 1. 强模型写测试契约

- 先写测试文件与接口类型约定。测试里严格遵守 Kern 硬约束（已写进 `AGENTS.md`）：
  - 无尾逗号、import 显式带 `.ts` / `.tsx` 后缀；
  - `noUncheckedIndexedAccess` 下不裸写 `arr[0].prop`（用判空或局部安全 helper）；
  - 跨包类型先确认归属包（如 `AssistantMessage` / `Usage` 在 `@kern/ai`，`AgentEvent` 在 `@kern/agent`），需要脚本辅助或 grep 包 `src/index.ts` 一次确认。
- 测试断言按「输入 → 精确预期」边界对照写清楚，避免模型实现对了却卡在你没定义的歧义边界上。

### 2. 派活给本地模型（优先用脚本，别手搓命令）

把切片指令写到 `/tmp/<slice>-prompt.txt`（模板见 [references/prompt-template.md](references/prompt-template.md)），然后运行：

```bash
bun .agents/skills/dogfood-self-evolution/scripts/run-dogfood.ts \
  --prompt-file /tmp/<slice>-prompt.txt \
  --max-turns 10 --timeout-sec 240 --out-dir /tmp/dogfood-<slice>
```

脚本会自动：隔离 `KERN_SESSION_DIR` 防污染默认会话目录、localhost 自动 `--no-api-key` 防泄露云端 Key、超时分级 `SIGINT` / `SIGKILL`、输出结构化 JSON 报告（退出码、耗时、LLM 调用数、累计 input/output token、工具数、`stdoutTail`）。

### 3. 正确读懂结果与硬门禁

脚本报告的 `exitCode` 含义：
- `0`：正常结束（仍必须看代码，不代表合格）；
- `2`：触发 `--max-turns` 护栏安全停止——**注意此时产物往往已经基本写好，只是最后一次验证 bash 被拦截**！先自己跑下面的硬门禁，很多时候只需确认已通过；
- `130`：中断退出（含超时触发的第一次 SIGINT）；
- `1`：运行/网络报错。

硬门禁必须在项目根目录跑全（不能只听模型自报测试过了）：

```bash
bun run check        # 含 typecheck + lint + format:check + test
git status --short   # 核对是否只动了白名单文件，没有越界改测试或内核
```

### 4. 强模型独立 Review

- 只改白名单内的缺陷（或规格本身遗漏的边界），修完跑 `bun run format` 与 `bun run check`。
- 用 `review` 逻辑自查三类高频遗漏：① 不可变/纯函数是否真没改原引用；② null/undefined 与边界值处理；③ 状态与计时（如折叠切换、历史游标）边界。
- **省 token 姿势**：在超长主会话里反复 review 会背着全部历史重复计 input。大模块 review 建议把「接口契约 + `git diff`」放进干净短会话/独立 API 请求里审，把强模型成本压到几千 token。
- 若本地模型在某红灯逻辑上卡了 2 轮还没收敛，**果断强模型直接接管写完**，不要在 dogfooding 上死磕。

### 5. 原子提交

- Review 通过后再 commit；依赖变更与功能代码分开提交；commit 规范遵守 `.agents/rules/git-commit-message.md`（改 ≥3 个 `packages/` 非测试代码文件须带 change-id）。

### 6. 规则回填（自进化的灵魂，绝不可省略）

每轮或关键切片结束时，强制做一次复盘并落盘修改，只回答并执行三件事：
1. **Kern harness 暴露了什么缺陷？**（门禁缺项、工具报错误导模型、循环无刹车、edit 粒度不够、参数难用等）→ **修进 Kern 代码并补回归测试**（或写进下一轮 `docs/changes/`）。
2. **本地模型踩了什么规则盲区？**（如 import 后缀、尾逗号、测试写法）→ **写进 `AGENTS.md`、`.agents/rules/` 或下次测试契约样板**。
3. **更新 `decisions.md` 或计划文档**：勾选已完成切片，记清有效分工数据，让下一轮不从零掷骰子。

没做第 6 步的 dogfooding 只是消耗电费，不叫自进化。

# Tasks: <变更主题>

> change-id：`<YYYYMMDD-<kebab主题>>` · 按依赖排序；每项完成后勾选，最后走 verification 规则自检。

- [ ] **任务 1：<目标>**
  - 涉及包与文件：<packages/...>
  - 验收点：<测试名或运行命令与预期结果>
- [ ] **任务 2：<目标>**
  - 涉及包与文件：<路径>
  - 验收点：<如何验证该项完成>
- [ ] **任务 N：收尾（全量 check + 文档同步 + 提交）**
  - 涉及文件：`docs/architecture.md`、README 等
  - 验收点：`bun run check` 全绿，`verification.md` 留痕齐全，commit 带 change-id

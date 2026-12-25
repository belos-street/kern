---
name: git-commit-message
description: 提交信息规范，约束 LLM 生成符合 Conventional Commits 的中文提交信息，复杂变更携带 change-id
alwaysApply: true
scene: git_message
---

# 提交信息规范

1. 遵循 Conventional Commits，格式：`<type>(<scope>): <中文摘要>`，scope 取 `ai`、`agent`、`cli`、`tui`、`docs`、`deps` 等；示例：`feat(ai): 支持本地 OpenAI-compatible 端点鉴权开关`。
2. 除必要术语（Provider、SSE、TUI、MCP 等）外，**使用中文描述**。
3. 复杂变更（改动 ≥3 个 `packages/` 非测试代码文件，或命中 `spec-first` 的方案）必须在提交信息中带 change-id，例如：
   `feat(cli): 新增本地模型列表命令 (change/20261225-local-models)`。
4. 每次提交只包含同一逻辑主题的文件，按包 / 功能分批提交，避免一个大杂烩 commit；不夹带顺手重构。
5. **严禁提交 `.env`、API Key、本地密钥文件或含完整密钥的日志**；提交前 `git status` 核对。
6. 未经用户明确要求，不执行 `git push`、不 force-push、不改写已发布提交。

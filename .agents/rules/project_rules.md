---
name: project_rules
description: 项目代码与文档写作总纲，声明 AI 生成的代码和教学文档必须遵循的规范来源
alwaysApply: true
---

# 代码与文档规范总纲

所有由 AI 生成的代码、测试、提交与文档都必须遵循以下参考文件。

## 一、代码规范（来源：belos-street 技能）

写代码前按场景查阅 `.agents/skills/belos-street/skill.md` 及对应 reference：

1. **代码组织与命名**：`reference/naming-conventions.md`（文件 kebab-case，函数 camelCase，类型 PascalCase）、`reference/code-organization.md`（一个文件一个关注点，复杂逻辑拆独立函数而非全塞在闭包里）；
2. **TypeScript 严格模式**：`reference/typescript-strictness.md` —— 优先 `unknown` 在边界收窄，不写 `any`（类型体操不得不写时集中局部）；`AgentTool` 默认泛型用 `object`；
3. **Bun 工程约定**：`reference/bun-project-conventions.md` —— 统一 Bun（`bun install` / `bun run` / `bun test`），lockfile（`bun.lock`）提交进库；能用内置 API 不引第三方运行时依赖；升级依赖单独提交；
4. **代码风格**：单引号、无分号、无尾逗号、2 空格、行宽 100（与 `.oxfmtrc.jsonc` 一致，跑 `bun run format`）；测试就近放 `src/*.test.ts`；
5. **错误处理**：协议层（Provider stream）永不 throw、把错误编码成 `error` 事件；业务 / 工具层失败可抛错或返回 `isError: true`，不静默吞错；
6. **注释语言**：中文注释为主，类型名 / 协议字段 / 事件名保留英文与 PI 对齐，方便逐文件对照 PI 源码。

## 二、教学文档与教程规范

写 `docs/teaching/`、`docs/upgrade/`、README 或架构说明时，遵循 `.agents/skills/belos-street/reference/doc-writing-guidelines.md`：

- **小白友好但代码诚实**：简单自包含示例必须完整可运行（标清怎么跑）；依赖真实模型 Key 或复杂环境的片段显式标注「示例需配置 `.env` / 本地模型」；严禁未标注的伪可运行代码；
- **结构完整**：概念类比 → 最小例子 → 在本仓库中的落点（具体文件与导出名）→ 常见坑 → 练习（「要求 + 提示 + 预期效果」三段）；
- **对比完整**：涉及选型时给出「本方案 + 同类方案 + 原生/基线方案」的对比（如裸 fetch vs SDK vs 本仓库适配器）；
- **可溯源**：引用的文件路径、函数名、导出名必须与当前源码一致，不凭记忆编造 API；不打印真实 API Key；
- 技术图优先用本地 SVG（`docs/assets/*.svg`）或 Mermaid，教学 HTML 直接内嵌自包含 SVG，不依赖外链图片。

## 三、技能一致性约束

- `AGENTS.md` 中声明的 skill 必须在 `.agents/skills/` 下存在对应目录与入口文件；
- **本项目专属约束**（层依赖、monorepo 命令、`docs/` 目录约定）写在 `.agents/rules/`，不要塞进跨项目复用的 `.agents/skills/`。

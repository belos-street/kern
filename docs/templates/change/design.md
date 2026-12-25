# Design: <变更主题>

> change-id：`<YYYYMMDD-<kebab主题>>` · 日期：`<YYYY-MM-DD>`

## 技术设计

<数据结构 / 事件流（AgentEvent / AssistantMessageEvent）/ 接口签名 / 包依赖方向。>

## 层边界符合性说明

- 依赖方向是否符合 `cli → agent → ai`？<是 / 如何满足>
- 扩展是否放在 `cli` 或独立包而非污染 `agent` / `ai`？<是 / 理由>
- 新增了哪些 `AgentLoopConfig` 字段？（默认应为「无」）

## 涉及文件清单

<精确到路径，分三类列出：改动 / 新增 / 删除。>

## 与既有文档和协议的关系

- `docs/architecture.md`：<需要同步哪些小节>
- Session JSONL 兼容：<是否兼容旧 session 文件 / 如何兼容>
- README 与 `docs/teaching/`：<是否影响入门教程>

## 风险与已知坑

<引用 .agents/memory/decisions.md 相关决策；真实模型兼容风险（DeepSeek / LM Studio 差异）等。>

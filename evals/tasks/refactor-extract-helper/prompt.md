`src/report.ts` 中两个导出函数的名称规范化逻辑重复。请在保持 `formatUser` 和 `formatAdmin` 的导出名与行为完全不变的前提下，重构提取一个内部 helper，减少重复代码。

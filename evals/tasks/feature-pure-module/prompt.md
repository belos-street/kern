在 `src/parse-range.ts` 中实现 `parseRange(input: string)`，规则如下：

- 输入是形如 `"1-3"` 或 `"5"` 的字符串；允许整个输入、连字符两侧及数字两侧有空白。
- 格式为 `start-end` 时返回 `{ start, end }`；格式为单个数字时返回 `{ start: n, end: n }`。
- 只接受非负整数；格式非法、包含非数字字符、出现多个连字符或 `start > end` 时返回 `null`。
- 保持现有导出接口 `Range` 与 `parseRange` 的名称不变。

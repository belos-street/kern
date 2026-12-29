import { expect, test } from 'bun:test'
import { sumRange } from './src/sum.ts'

test('sums an inclusive range', () => {
  expect(sumRange(1, 3)).toBe(6)
  expect(sumRange(3, 3)).toBe(3)
})

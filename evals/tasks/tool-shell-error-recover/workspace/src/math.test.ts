import { expect, test } from 'bun:test'
import { add } from './math.ts'

test('adds numbers', () => {
  expect(add(2, 3)).toBe(5)
})

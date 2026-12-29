import { DEFAULT_TAX_RATE } from './config.ts'

export function totalWithTax(subtotalCents: number, taxRate: number = DEFAULT_TAX_RATE): number {
  return Math.round(subtotalCents * (1 + taxRate / 100))
}

import { describe, expect, it } from 'vitest'
import { parseQty, formatQty, QTY_SCALE } from '../src/quantity.js'

describe('parseQty', () => {
  it('reads ordinary quantities', () => {
    expect(parseQty('2')).toBe(2 * QTY_SCALE)
    expect(parseQty('1.25')).toBe(12_500)
    expect(parseQty(' 1,000 ')).toBe(1000 * QTY_SCALE)
    expect(parseQty('-3')).toBe(-3 * QTY_SCALE)
  })

  it('says "not a number" for text it cannot read', () => {
    expect(parseQty('')).toBeNull()
    expect(parseQty('abc')).toBeNull()
    expect(parseQty('1.2.3')).toBeNull()
  })

  it('a barcode scanned into a quantity box is not a quantity, and does not throw', () => {
    expect(() => parseQty('8901234567890')).not.toThrow()
    expect(parseQty('8901234567890')).toBeNull()
    expect(parseQty('-8901234567890')).toBeNull()
    expect(parseQty('9'.repeat(400))).toBeNull()
  })

  it('the largest quantity it can hold still reads', () => {
    const big = parseQty('900000000000')
    expect(big).not.toBeNull()
    expect(formatQty(big!)).toBe('900000000000')
  })
})

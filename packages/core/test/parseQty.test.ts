import { describe, expect, it } from 'vitest'
import {
  parseQty, formatQty, QTY_SCALE, QTY_ZERO, MOST_TYPED_UNITS, pastTypedLimit, fromTypedUnits,
} from '../src/quantity.js'

describe('a quantity typed into a box', () => {
  it('anything a person counts is under the limit', () => {
    for (const t of ['', '-', '.', '1.', '0.3', '12', '-5', '99999', '1,000']) expect(pastTypedLimit(t)).toBe(false)
  })

  it('a barcode is past it, at any length a scanner has typed so far', () => {
    expect(pastTypedLimit('100000')).toBe(true)
    expect(pastTypedLimit('8901234567890')).toBe(true)
    expect(pastTypedLimit('890123450002800000')).toBe(true)
    expect(pastTypedLimit('-100000')).toBe(true)
    expect(pastTypedLimit('9'.repeat(400))).toBe(true)
  })

  it('fromTypedUnits never throws: past the limit is no quantity', () => {
    expect(fromTypedUnits(2)).toBe(2 * QTY_SCALE)
    expect(fromTypedUnits(0.25)).toBe(2500)
    expect(fromTypedUnits(MOST_TYPED_UNITS)).toBe(MOST_TYPED_UNITS * QTY_SCALE)
    expect(fromTypedUnits(89012345000280)).toBe(QTY_ZERO)
    expect(fromTypedUnits(1e400)).toBe(QTY_ZERO)
    expect(fromTypedUnits(Number.NaN)).toBe(QTY_ZERO)
  })
})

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

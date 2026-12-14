import { describe, it, expect } from 'vitest'
import { Batches, Money, Quantity, type ProductListItem } from '@shopos/core'
import { splitByPrice } from '../src/pages/billing/cart'
import type { CartLine } from '../src/core/useBillTabs'

const rupees = (r: number) => Money.rupees(r)

/**
 * "Split by price" on a bill line (070). Till 1, 14 Dec: 188 Ball Pens on one
 * line at ₹10, when 138 were at ₹10 and 50 printed ₹12.
 */

const pen = { id: 'pen', name: 'Ball Pen (black)', baseUnit: 'piece' } as unknown as ProductListItem
const units = [
  { saleUnit: 'piece', baseUnits: Quantity.fromUnits(1), isDefault: true, mrp: null },
  { saleUnit: 'box', baseUnits: Quantity.fromUnits(10), isDefault: false, mrp: null },
]
const line = (qty: number, over: Partial<CartLine> = {}): CartLine => ({
  key: 'l1', product: pen, saleUnit: 'piece', units, qty, rate: 1000,
  source: 'base_rate', sourceId: null, manual: false, pricedFor: 'piece\u0000188', ...over,
} as CartLine)

const choice = (pick: string, mrp: number, units: number): Batches.PriceChoice => ({
  pick, batchNos: [pick], expiryDate: null, mrp: rupees(mrp), rate: rupees(mrp), balance: Quantity.fromUnits(units),
})
const split = (available: number, ...others: Batches.PriceChoice[]): Batches.PriceSplit =>
  ({ available: Quantity.fromUnits(available), others })

const key = (i: number) => `new-${i}`

describe('splitting a line by price', () => {
  it('keeps what its price holds and puts the rest at the other price', () => {
    const [kept, moved, ...rest] = splitByPrice(line(188), split(138, choice('b12', 12, 50)), key)
    expect(rest).toEqual([])
    expect(kept).toMatchObject({ key: 'l1', qty: 138, rate: 1000 })
    expect(moved).toMatchObject({ key: 'new-0', qty: 50, batchPick: 'b12', batchMrp: rupees(12), rate: rupees(12), manual: false })
  })

  it('leaves every line to be priced again for what it now is', () => {
    for (const l of splitByPrice(line(188), split(138, choice('b12', 12, 50)), key)) expect(l.pricedFor).toBeUndefined()
  })

  it('goes through the other prices cheapest first, each up to what it holds', () => {
    const lines = splitByPrice(line(200), split(100, choice('b12', 12, 50), choice('b14', 14, 80)), key)
    expect(lines.map((l) => [l.batchPick ?? null, l.qty])).toEqual([[null, 100], ['b12', 50], ['b14', 50]])
  })

  it('keeps past every price on the first line, sold short as before', () => {
    const lines = splitByPrice(line(200), split(138, choice('b12', 12, 50)), key)
    expect(lines.map((l) => l.qty)).toEqual([150, 50])
  })

  it('drops the first line when its price holds none', () => {
    const lines = splitByPrice(line(30), split(0, choice('b12', 12, 50)), key)
    expect(lines.map((l) => [l.key, l.qty])).toEqual([['new-0', 30]])
  })

  it('turns boxes into pieces, the unit the shelf is counted in', () => {
    const lines = splitByPrice(line(3, { saleUnit: 'box' }), split(20, choice('b12', 12, 50)), key)
    expect(lines.map((l) => [l.saleUnit, l.qty])).toEqual([['piece', 20], ['piece', 10]])
  })
})

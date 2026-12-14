import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { Money, Quantity, type Batches, type ProductListItem } from '@shopos/core'
import { rowShelfPrices, RowMrps, RowSplit } from '../src/pages/inventory/ShelfPrices'

/**
 * The Items list for an item on the shelf at two prices. Ball Pen (black) is a
 * variant, so its family's row -- all the list shows until it is opened -- has
 * to say it (till 1, 15 Dec: the family row showed one MRP).
 */

afterEach(cleanup)

const item = (id: string, over: Partial<ProductListItem> = {}) => ({ id, name: id, variantLabel: null, ...over }) as unknown as ProductListItem
const at = (mrp: number, units: number): Batches.PriceChoice => ({
  pick: `p${mrp}`, batchNos: [], expiryDate: null, mrp: Money.rupees(mrp), rate: Money.rupees(mrp), balance: Quantity.fromUnits(units),
})

describe('an item at two prices on the Items list', () => {
  const pen = item('pen')
  const black = item('black', { variantLabel: 'black' })
  const blue = item('blue', { variantLabel: 'blue' })
  const prices = new Map([['black', [at(10, 138), at(12, 50)]]])

  it('shows on the family row when a variant holds two prices', () => {
    const found = rowShelfPrices(prices, pen, [black, blue])
    expect(found.map((f) => f.label)).toEqual(['black'])
    const { container } = render(<><RowMrps mrp={Money.rupees(10)} found={found} /><RowSplit found={found} /></>)
    expect(container.textContent).toContain('₹10.00 · ₹12.00')
    expect(container.textContent).toContain('black: 138 at ₹10.00 · 50 at ₹12.00')
  })

  it('says nothing for a family all at one price', () => {
    expect(rowShelfPrices(new Map(), pen, [black, blue])).toEqual([])
  })
})

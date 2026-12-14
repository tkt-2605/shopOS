import { describe, it, expect, vi, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import { FEATURES_OFF, Quantity, Totals, type ProductListItem } from '@shopos/core'
import type { CartLine } from '../src/core/useBillTabs'
import { totalsLinesOf } from '../src/pages/billing/cart'

/**
 * The bill's quantity box with a barcode scanned into it, as at KS on 13-14
 * Dec: the line keeps the quantity it had, and the screen stays up.
 */

vi.mock('../src/core/CoreProvider', () => ({ useCore: () => ({ stockPolicy: 'allow', features: FEATURES_OFF }) }))
const { CartTable } = await import('../src/pages/billing/CartTable')

afterEach(cleanup)

const pen = {
  id: 'pen', name: 'Pen', baseUnit: 'piece', taxRateBp: 0, cessRateBp: 0, discountBlocked: false, mrp: 1000, qtyOnHand: 100,
} as unknown as ProductListItem

const first: CartLine = {
  key: 'l1', product: pen, saleUnit: 'piece', units: [{ saleUnit: 'piece', baseUnits: Quantity.fromUnits(1), isDefault: true }],
  qty: 2, rate: 900, source: 'base_rate', sourceId: null, manual: false,
} as unknown as CartLine

let latest: CartLine[] = []
function Bill() {
  const [lines, setLines] = useState([first])
  latest = lines
  return (
    <CartTable lines={lines} totals={Totals.computeTotals(totalsLinesOf(lines), 0 as never)} short={new Map()}
      canOverridePrice={false}
      onEdit={(key, change) => setLines((ls) => ls.map((l) => (l.key === key ? change(l) : l)))}
      onRate={vi.fn()} onRemove={vi.fn()} />
  )
}

const qtyBox = () => screen.getByDisplayValue(String(latest[0]!.qty)) as HTMLInputElement

describe('the quantity box on the bill', () => {
  it('a barcode scanned into it leaves the quantity as it was', () => {
    render(<Bill />)
    fireEvent.focus(qtyBox())
    for (const digit of '890123450002800000') {
      const box = qtyBox()
      fireEvent.change(box, { target: { value: box.value + digit } })
    }
    expect(latest[0]!.qty).toBe(2)
    expect(qtyBox().value).toBe('2')
  })

  it('a quantity typed in is taken as before', () => {
    render(<Bill />)
    fireEvent.focus(qtyBox())
    fireEvent.change(qtyBox(), { target: { value: '12' } })
    expect(latest[0]!.qty).toBe(12)
  })
})

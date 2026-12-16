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

afterEach(() => { cleanup(); vi.restoreAllMocks(); scanned = []; done = 0 })

const pen = {
  id: 'pen', name: 'Pen', baseUnit: 'piece', taxRateBp: 0, cessRateBp: 0, discountBlocked: false, mrp: 1000, qtyOnHand: 100,
} as unknown as ProductListItem

const first: CartLine = {
  key: 'l1', product: pen, saleUnit: 'piece', units: [{ saleUnit: 'piece', baseUnits: Quantity.fromUnits(1), isDefault: true }],
  qty: 2, rate: 900, source: 'base_rate', sourceId: null, manual: false,
} as unknown as CartLine

let latest: CartLine[] = []
let scanned: string[] = []
let done = 0
function Bill() {
  const [lines, setLines] = useState([first])
  latest = lines
  return (
    <CartTable lines={lines} totals={Totals.computeTotals(totalsLinesOf(lines), 0 as never)} short={new Map()}
      canOverridePrice={false}
      onEdit={(key, change) => setLines((ls) => ls.map((l) => (l.key === key ? change(l) : l)))}
      onRate={vi.fn()} onRemove={vi.fn()}
      onScanned={(code) => scanned.push(code)} onQtyDone={() => { done += 1 }} />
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

describe('scanning from the quantity box (17 Dec)', () => {
  it('puts the scanned item on the bill and keeps the quantity typed', () => {
    let t = 10_000
    vi.spyOn(Date, 'now').mockImplementation(() => t)
    render(<Bill />)
    fireEvent.focus(qtyBox())
    fireEvent.change(qtyBox(), { target: { value: '5' } })
    t += 2_000
    for (const digit of '8901234500028') {
      t += 6
      const box = qtyBox()
      fireEvent.keyDown(box, { key: digit })
      fireEvent.change(box, { target: { value: box.value + digit } })
    }
    t += 6
    fireEvent.keyDown(qtyBox(), { key: 'Enter' })
    expect(scanned).toEqual(['8901234500028'])
    expect(latest[0]!.qty).toBe(5)
    expect(done).toBe(0)
  })

  it('Enter after typing a quantity goes back to the scan box', () => {
    let t = 10_000
    vi.spyOn(Date, 'now').mockImplementation(() => t)
    render(<Bill />)
    fireEvent.focus(qtyBox())
    fireEvent.keyDown(qtyBox(), { key: '3' })
    fireEvent.change(qtyBox(), { target: { value: '3' } })
    t += 400
    fireEvent.keyDown(qtyBox(), { key: 'Enter' })
    expect(done).toBe(1)
    expect(scanned).toEqual([])
    expect(latest[0]!.qty).toBe(3)
  })
})

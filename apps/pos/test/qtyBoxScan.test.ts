import { describe, it, expect } from 'vitest'
import { Quantity, type ProductListItem } from '@shopos/core'
import { qtyGuard, SCAN_GAP_MS } from '../src/ui/qtyBox'
import { emptyCart, snapshotOf } from '../src/core/billCarts'
import { totalsLinesOf, underCostOf } from '../src/pages/billing/cart'
import type { CartLine } from '../src/core/useBillTabs'

/**
 * A barcode scanned into a line's quantity box (KS, 13-14 Dec): the line took
 * the barcode as its quantity and the bill screen fell over with "qty out of
 * safe range" while saving the held bill.
 */

/** What a scanner does to a box: one digit at a time, a few ms apart, onto what the box shows. */
function scanInto(start: string, code: string, gapMs = 8) {
  let t = 1_000
  const guard = qtyGuard(() => t)
  guard.focus(start)
  let shown = start
  for (const digit of code) {
    t += gapMs
    shown = guard.next(shown + digit)
  }
  return { shown, guard, later: (ms: number) => { t += ms } }
}

describe('a quantity box a barcode is scanned into', () => {
  it('keeps the quantity it had when the cashier came into it', () => {
    expect(scanInto('1', '8901234567890').shown).toBe('1')
    expect(scanInto('3', '890123450002800000').shown).toBe('3')
    expect(scanInto('', '2020000000000').shown).toBe('')
  })

  it('takes typing again once the scan is over', () => {
    const { guard, later } = scanInto('1', '8901234567890')
    later(SCAN_GAP_MS + 1)
    expect(guard.next('12')).toBe('12')
  })

  it('ordinary quantities are typed as before, big or fractional', () => {
    let t = 0
    const guard = qtyGuard(() => (t += 300))
    guard.focus('1')
    for (const typed of ['', '2', '25', '250', '2500', '25000', '0.3', '99999']) expect(guard.next(typed)).toBe(typed)
  })

  it('a cashier typing fast is not mistaken for a scan until past 99,999', () => {
    const guard = qtyGuard(() => 0)
    guard.focus('')
    expect(guard.next('12')).toBe('12')
    expect(guard.next('120')).toBe('120')
  })
})

const pen = {
  id: 'pen', name: 'Pen', baseUnit: 'piece', taxRateBp: 0, cessRateBp: 0, discountBlocked: false, isStockTracked: true,
} as unknown as ProductListItem

const line = (qty: number): CartLine => ({
  key: 'l1', product: pen, saleUnit: 'piece', units: [{ saleUnit: 'piece', baseUnits: Quantity.fromUnits(1), isDefault: true }],
  qty, rate: 1000, source: 'base_rate', sourceId: null, manual: false,
} as unknown as CartLine)

describe('a cart holding a quantity no one could have meant', () => {
  const barcodeQty = 89012345000280

  it('saves its held bill instead of throwing; the line is no quantity', () => {
    const cart = { ...emptyCart(), lines: [line(barcodeQty)] }
    expect(() => snapshotOf(cart)).not.toThrow()
    expect(snapshotOf(cart).lines[0]!.qty).toBe(Quantity.QTY_ZERO)
  })

  it('totals and the below-cost warning do not throw either', () => {
    expect(() => totalsLinesOf([line(barcodeQty)])).not.toThrow()
    expect(() => underCostOf([line(barcodeQty)], [0], new Map([['pen', 500]]))).not.toThrow()
  })

  it('an ordinary line is untouched', () => {
    const cart = { ...emptyCart(), lines: [line(3)] }
    expect(snapshotOf(cart).lines[0]!.qty).toBe(Quantity.fromUnits(3))
  })
})

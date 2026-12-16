import { describe, it, expect } from 'vitest'
import { Quantity, type ProductListItem } from '@shopos/core'
import { qtyGuard, SCAN_GAP_MS, SCANNER_KEY_GAP_MS } from '../src/ui/qtyBox'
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

/**
 * And the scan goes on (17 Dec): a scanner's keys, a few ms apart and ending
 * in Enter, are a code for the scan box; a person's Enter is "done".
 */
describe('keys in a quantity box', () => {
  /** Keys at `gap` ms apart onto a box holding `value`, then Enter. */
  function keys(value: string, typed: string, gap: number) {
    let t = 5_000
    const guard = qtyGuard(() => t)
    guard.focus(value)
    for (const k of typed) {
      t += gap
      expect(guard.key(k, value)).toBeNull()
    }
    t += gap
    return guard.key('Enter', value)
  }

  it('a scanner’s keys and Enter are a scan, with the quantity it had before', () => {
    expect(keys('2', '8901234500028', 6)).toEqual({ kind: 'scan', code: '8901234500028', restore: '2' })
  })

  it('a person’s quantity and Enter are done, back to the scan box', () => {
    expect(keys('2', '12', 140)).toEqual({ kind: 'done' })
    // Even four quick-looking keys are not a scan once a pause has come before Enter.
    let t = 0
    const guard = qtyGuard(() => t)
    guard.focus('1')
    for (const k of '1234') { t += 5; guard.key(k, '1') }
    t += SCANNER_KEY_GAP_MS + 200
    expect(guard.key('Enter', '1234')).toEqual({ kind: 'done' })
  })

  it('a short burst is not a scan', () => {
    expect(keys('2', '12', 5)).toEqual({ kind: 'done' })
  })

  it('Escape is done, and arrows and Backspace are the box’s own', () => {
    const guard = qtyGuard(() => 0)
    guard.focus('3')
    expect(guard.key('ArrowUp', '3')).toBeNull()
    expect(guard.key('Backspace', '3')).toBeNull()
    expect(guard.key('Escape', '3')).toEqual({ kind: 'done' })
  })

  it('the quantity to keep is the one before the scan started, not the one at focus', () => {
    let t = 0
    const guard = qtyGuard(() => t)
    guard.focus('1')
    t += 1_000
    guard.key('5', '1') // a person types 5: the box now holds 15
    t += 1_000
    for (const k of '8901234500028') { t += 5; guard.key(k, '15') }
    t += 5
    expect(guard.key('Enter', '15')).toMatchObject({ kind: 'scan', restore: '15' })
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

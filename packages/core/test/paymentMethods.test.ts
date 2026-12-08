import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createBill, submitBill } from '../src/services/billing.js'
import { processReturn } from '../src/services/returns.js'
import { recordPayment } from '../src/services/payments.js'
import { paySupplier } from '../src/services/payables.js'
import { createSupplier } from '../src/services/suppliers.js'
import { createStockEntry, submitStockEntry } from '../src/services/stockEntry.js'
import { methodName, HANDED_OVER } from '../src/domain/paymentMethods.js'
import { rupees, type Money } from '../src/money.js'
import { fromUnits } from '../src/quantity.js'
import { freshDb, makeProduct, makeCustomer, type Fixture } from './helpers.js'

/**
 * Ways to pay as rows (095). Cheque and bank transfer are ways to pay like any
 * other, and land in "UPI and bank transfers" (decided 9 Dec). A method the
 * shop has no row for is refused by the database, not posted to a guess.
 */

let fx: Fixture
let pen: string
let customer: string

beforeEach(async () => {
  fx = await freshDb()
  pen = await makeProduct(fx.db, { name: 'Pen', baseRate: rupees(100) })
  customer = await makeCustomer(fx.db, 'Anand')
  const stock = await createStockEntry(fx.db, {
    entryType: 'purchase', postingDate: '2026-06-01',
    lines: [{ productId: pen, qty: fromUnits(50), unitCost: rupees(50) }], actorId: fx.adminId,
  })
  if (!stock.ok) throw new Error(stock.code)
  await submitStockEntry(fx.db, { entryId: stock.entryId, actorId: fx.adminId })
})
afterEach(async () => { await fx.db.close() })

const posted = async (voucherId: string) =>
  fx.db.query<{ account: string; debit: number; credit: number }>(
    `SELECT account, debit, credit FROM gl_entries WHERE voucher_id = ? AND is_reversal = 0 ORDER BY account`, [voucherId])

async function sellBy(method: string): Promise<{ billId: string; total: Money }> {
  const draft = await createBill(fx.db, {
    registerId: fx.seed.registerId, lines: [{ productId: pen, qty: fromUnits(2) }], customerId: customer, actorId: fx.adminId,
  })
  if (!draft.ok) throw new Error(draft.code)
  const done = await submitBill(fx.db, {
    billId: draft.billId, payments: [{ method: method as 'cash', amount: draft.grandTotal }], actorId: fx.adminId,
  })
  if (!done.ok) throw new Error(done.code)
  return { billId: draft.billId, total: draft.grandTotal }
}

describe('the ways to pay', () => {
  it('ships every way the product names, each with the account its money lands in', async () => {
    const rows = await fx.db.query<{ id: string; account: string | null }>(
      `SELECT id, account FROM payment_methods ORDER BY sort`)
    expect(Object.fromEntries(rows.map((r) => [r.id, r.account]))).toEqual({
      cash: 'cash', upi: 'upi', card: 'card', cheque: 'upi', neft: 'upi',
      credit: 'debtors', loyalty: 'loyalty', adjustment: null,
    })
    for (const id of HANDED_OVER) expect(rows.some((r) => r.id === id)).toBe(true)
  })

  it('posts a bill paid by cheque, and one by bank transfer, to UPI and bank transfers', async () => {
    for (const method of ['cheque', 'neft']) {
      const { billId, total } = await sellBy(method)
      expect(await posted(billId)).toContainEqual({ account: 'upi', debit: total, credit: 0 })
    }
  })

  it('takes a khata payment and pays a supplier by bank transfer', async () => {
    const paid = await recordPayment(fx.db, { customerId: customer, amount: rupees(50) as Money, method: 'cheque', actorId: fx.adminId })
    if (!paid.ok) throw new Error(paid.code)
    expect(await posted(paid.paymentId)).toContainEqual({ account: 'upi', debit: rupees(50), credit: 0 })

    const made = await createSupplier(fx.db, { name: 'Ravi Traders', actorId: fx.adminId })
    if (!made.ok) throw new Error(made.code)
    const out = await paySupplier(fx.db, { supplierId: made.supplierId, amount: rupees(30) as Money, method: 'neft', actorId: fx.adminId })
    if (!out.ok) throw new Error(out.code)
    expect(await posted(out.paymentId)).toContainEqual({ account: 'upi', debit: 0, credit: rupees(30) })
  })

  it('refunds a return by cheque out of the same account', async () => {
    const { billId } = await sellBy('cash')
    const [line] = await fx.db.query<{ id: string }>(`SELECT id FROM bill_items WHERE bill_id = ?`, [billId])
    const back = await processReturn(fx.db, {
      billId, lines: [{ billItemId: line!.id, qty: fromUnits(1) }], refundMethod: 'cheque', actorId: fx.adminId,
    })
    if (!back.ok) throw new Error(back.code)
    const rows = await posted(back.returnId)
    expect(rows.find((r) => r.account === 'upi')?.credit).toBeGreaterThan(0)
  })

  it('refuses a way to pay the shop has no row for', async () => {
    await expect(sellBy('barter')).rejects.toThrow()
  })

  it('names each way on screen and paper', () => {
    expect(methodName('neft')).toBe('Bank transfer')
    expect(methodName('upi')).toBe('UPI')
    expect(methodName('wallet')).toBe('Wallet')
  })
})

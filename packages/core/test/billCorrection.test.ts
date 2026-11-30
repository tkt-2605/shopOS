import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { rupees, ZERO, type Money } from '../src/money.js'
import { fromUnits, toUnits } from '../src/quantity.js'
import { createBill, saveDraft, submitBill, amendBill } from '../src/services/billing.js'
import { createReturn, submitReturn } from '../src/services/returns.js'
import { recordPayment, advanceCredit, customerOutstanding } from '../src/services/payments.js'
import { closeBooks } from '../src/services/books.js'
import { getOrOpenSession } from '../src/services/cash.js'
import { currentStock, postMovement, recomputeStock } from '../src/services/stock.js'
import { findDiscrepancies } from '../src/services/discrepancies.js'
import { postMissingGl } from '../src/services/ledger.js'
import { SUBMITTED, CANCELLED } from '../src/integrity/docstatus.js'
import { freshDb, makeProduct, makeCustomer, type Fixture } from './helpers.js'
import { newId } from '../src/ids.js'

/**
 * Editing an issued bill (`billing/amend.ts`, `billing/correct.ts`): the
 * original stands until the corrected copy is paid, and then the two change
 * places in one transaction -- stock, drawer, books and money already taken.
 */

let fx: Fixture
let pen: string
let khata: string

const JUNE_10 = new Date('2026-06-10T10:00:00')
const JUNE_20 = new Date('2026-06-20T10:00:00')

beforeEach(async () => {
  fx = await freshDb()
  pen = await makeProduct(fx.db, { name: 'Pen', baseRate: rupees(100), taxRateBp: 0 })
  await fx.db.transaction(async (tx) => {
    await postMovement(tx, {
      productId: pen, qtyChange: fromUnits(20), unitCost: rupees(50),
      voucherType: 'opening', voucherId: newId(), postingDate: '2026-01-01',
    })
  })
  khata = await makeCustomer(fx.db)
  await fx.db.execute(`UPDATE customers SET credit_enforcement = 'none' WHERE id = ?`, [khata])
})
afterEach(async () => { await fx.db.close() })

async function sell(units: number, how: 'cash' | 'credit', customerId: string | null = null) {
  const draft = await createBill(fx.db, {
    registerId: fx.seed.registerId,
    ...(customerId ? { customerId } : {}),
    lines: [{ productId: pen, qty: fromUnits(units) }],
    actorId: fx.adminId,
    now: JUNE_10,
  })
  if (!draft.ok) throw new Error(draft.code)
  const done = await submitBill(fx.db, {
    billId: draft.billId, payments: [{ method: how, amount: draft.grandTotal }], actorId: fx.adminId, now: JUNE_10,
  })
  if (!done.ok) throw new Error(done.code)
  return { billId: draft.billId, docNo: done.docNo }
}

/** Opens the correction and sets it to `units` pens, as the counter would. */
async function correct(billId: string, units: number, extra: { postingDate?: string; customerId?: string | null } = {}) {
  const opened = await amendBill(fx.db, { billId, actorId: fx.adminId, now: JUNE_20 })
  if (!opened.ok) throw new Error(opened.code)
  const saved = await saveDraft(fx.db, {
    billId: opened.billId,
    registerId: fx.seed.registerId,
    customerId: extra.customerId === undefined ? khata : extra.customerId,
    lines: [{ productId: pen, qty: fromUnits(units) }],
    ...(extra.postingDate ? { postingDate: extra.postingDate } : {}),
    actorId: fx.adminId,
    now: JUNE_20,
  })
  if (!saved.ok) throw new Error(saved.code)
  return saved
}

async function statusOf(billId: string) {
  const [row] = await fx.db.query<{ docstatus: number; posting_date: string; doc_no: string; amended_from: string | null }>(
    'SELECT docstatus, posting_date, doc_no, amended_from FROM bills WHERE id = ?', [billId])
  return row!
}

async function booksBalance(): Promise<number> {
  const [row] = await fx.db.query<{ off: number }>('SELECT COALESCE(SUM(debit) - SUM(credit), 0) AS off FROM gl_entries')
  return row!.off
}

describe('editing a bill', () => {
  it('replaces it when the correction is paid, dated as the original, with the stock and books right', async () => {
    const sale = await sell(3, 'cash')
    const draft = await correct(sale.billId, 2, { customerId: null })

    // Until it is paid, the original stands.
    expect((await statusOf(sale.billId)).docstatus).toBe(SUBMITTED)
    expect(toUnits(await currentStock(fx.db, pen))).toBe(17)

    const done = await submitBill(fx.db, {
      billId: draft.billId, payments: [{ method: 'cash', amount: rupees(200) }], actorId: fx.adminId, now: JUNE_20,
    })
    if (!done.ok) throw new Error(done.code)
    expect(done.corrected).toEqual({ docNo: sale.docNo, applied: ZERO, pointsCarried: 0 })

    expect((await statusOf(sale.billId)).docstatus).toBe(CANCELLED)
    const corrected = await statusOf(draft.billId)
    expect(corrected).toMatchObject({ docstatus: SUBMITTED, posting_date: '2026-06-10', amended_from: sale.billId })
    expect(corrected.doc_no).not.toBe(sale.docNo)
    expect(toUnits(await currentStock(fx.db, pen))).toBe(18)
    expect(await booksBalance()).toBe(0)
  })

  it('takes the date the administrator gives it, and refuses one after today', async () => {
    const sale = await sell(1, 'cash')
    const draft = await correct(sale.billId, 1, { postingDate: '2026-06-15', customerId: null })
    const done = await submitBill(fx.db, {
      billId: draft.billId, payments: [{ method: 'upi', amount: rupees(100) }], actorId: fx.adminId, now: JUNE_20,
    })
    if (!done.ok) throw new Error(done.code)
    expect((await statusOf(draft.billId)).posting_date).toBe('2026-06-15')

    const again = await sell(1, 'cash')
    const opened = await amendBill(fx.db, { billId: again.billId, actorId: fx.adminId, now: JUNE_20 })
    if (!opened.ok) throw new Error(opened.code)
    const future = await saveDraft(fx.db, {
      billId: opened.billId, registerId: fx.seed.registerId,
      lines: [{ productId: pen, qty: fromUnits(1) }], postingDate: '2026-06-21', actorId: fx.adminId, now: JUNE_20,
    })
    expect(future).toMatchObject({ ok: false, code: 'DATE_IN_FUTURE' })
  })

  it('keeps its date and notes when the counter saves it without them', async () => {
    const sale = await sell(1, 'cash')
    const opened = await amendBill(fx.db, { billId: sale.billId, actorId: fx.adminId, now: JUNE_20 })
    if (!opened.ok) throw new Error(opened.code)
    await fx.db.execute(`UPDATE bills SET notes = 'deliver Friday' WHERE id = ?`, [opened.billId])
    await saveDraft(fx.db, {
      billId: opened.billId, registerId: fx.seed.registerId,
      lines: [{ productId: pen, qty: fromUnits(2) }], actorId: fx.adminId, now: JUNE_20,
    })
    const [row] = await fx.db.query<{ posting_date: string; notes: string | null }>(
      'SELECT posting_date, notes FROM bills WHERE id = ?', [opened.billId])
    expect(row).toEqual({ posting_date: '2026-06-10', notes: 'deliver Friday' })
  })

  it('sets money already paid on the original against the correction', async () => {
    const sale = await sell(5, 'credit', khata)
    const paid = await recordPayment(fx.db, { customerId: khata, amount: rupees(200), method: 'cash', actorId: fx.adminId })
    if (!paid.ok) throw new Error(paid.code)
    expect(await customerOutstanding(fx.db, khata)).toBe(rupees(300))

    const draft = await correct(sale.billId, 4)
    const done = await submitBill(fx.db, {
      billId: draft.billId, payments: [{ method: 'credit', amount: rupees(400) }], actorId: fx.adminId, now: JUNE_20,
    })
    if (!done.ok) throw new Error(done.code)
    expect(done.corrected?.applied).toBe(rupees(200))
    expect(await customerOutstanding(fx.db, khata)).toBe(rupees(200))
    expect((await advanceCredit(fx.db, khata)).amount).toBe(ZERO)
    expect(await booksBalance()).toBe(0)
  })

  it('holds what was overpaid as the customer\'s advance when the correction comes to less', async () => {
    const sale = await sell(5, 'credit', khata)
    await recordPayment(fx.db, { customerId: khata, amount: rupees(500), method: 'cash', actorId: fx.adminId })

    const draft = await correct(sale.billId, 3)
    const done = await submitBill(fx.db, {
      billId: draft.billId, payments: [{ method: 'credit', amount: rupees(300) }], actorId: fx.adminId, now: JUNE_20,
    })
    if (!done.ok) throw new Error(done.code)
    expect(done.corrected?.applied).toBe(rupees(300))
    expect(await customerOutstanding(fx.db, khata)).toBe(ZERO)
    expect((await advanceCredit(fx.db, khata)).amount).toBe(rupees(200))
  })

  it('takes none of it for a different customer: the money is the first one\'s', async () => {
    const other = await makeCustomer(fx.db, 'Other')
    await fx.db.execute(`UPDATE customers SET credit_enforcement = 'none' WHERE id = ?`, [other])
    const sale = await sell(2, 'credit', khata)
    await recordPayment(fx.db, { customerId: khata, amount: rupees(200), method: 'cash', actorId: fx.adminId })

    const draft = await correct(sale.billId, 2, { customerId: other })
    const done = await submitBill(fx.db, {
      billId: draft.billId, payments: [{ method: 'credit', amount: rupees(200) }], actorId: fx.adminId, now: JUNE_20,
    })
    if (!done.ok) throw new Error(done.code)
    expect(done.corrected?.applied).toBe(ZERO)
    expect((await advanceCredit(fx.db, khata)).amount).toBe(rupees(200))
    expect(await customerOutstanding(fx.db, other)).toBe(rupees(200))
  })

  it('undoes everything when the correction is refused, and the original stands', async () => {
    const sale = await sell(3, 'cash')
    const draft = await correct(sale.billId, 2, { customerId: null })
    const refused = await submitBill(fx.db, {
      billId: draft.billId, payments: [{ method: 'cash', amount: rupees(150) }], actorId: fx.adminId, now: JUNE_20,
    })
    expect(refused).toMatchObject({ ok: false, code: 'PAYMENT_MISMATCH' })
    expect((await statusOf(sale.billId)).docstatus).toBe(SUBMITTED)
    expect(toUnits(await currentStock(fx.db, pen))).toBe(17)
    expect(await booksBalance()).toBe(0)
  })

  it('is refused for a bill with goods taken back, one already corrected, and one being corrected', async () => {
    const returned = await sell(2, 'cash')
    const [item] = await fx.db.query<{ id: string }>('SELECT id FROM bill_items WHERE bill_id = ?', [returned.billId])
    const ret = await createReturn(fx.db, {
      billId: returned.billId, lines: [{ billItemId: item!.id, qty: fromUnits(1) }], refundMethod: 'cash', actorId: fx.adminId,
    })
    if (!ret.ok) throw new Error(ret.code)
    await submitReturn(fx.db, { returnId: ret.returnId, actorId: fx.adminId })
    expect(await amendBill(fx.db, { billId: returned.billId, actorId: fx.adminId }))
      .toMatchObject({ ok: false, code: 'HAS_RETURNS' })

    const sale = await sell(1, 'cash')
    await amendBill(fx.db, { billId: sale.billId, actorId: fx.adminId, now: JUNE_20 })
    expect(await amendBill(fx.db, { billId: sale.billId, actorId: fx.adminId }))
      .toMatchObject({ ok: false, code: 'BEING_CORRECTED' })

    const once = await sell(1, 'cash')
    const draft = await correct(once.billId, 1, { customerId: null })
    const done = await submitBill(fx.db, {
      billId: draft.billId, payments: [{ method: 'cash', amount: rupees(100) }], actorId: fx.adminId, now: JUNE_20,
    })
    if (!done.ok) throw new Error(done.code)
    expect(await amendBill(fx.db, { billId: once.billId, actorId: fx.adminId }))
      .toMatchObject({ ok: false, code: 'ALREADY_CORRECTED', docNo: done.docNo })
  })

  it('is refused in a closed month, and cannot be dated into one', async () => {
    const sale = await sell(1, 'cash')
    const later = await sell(1, 'cash')
    const opened = await amendBill(fx.db, { billId: later.billId, actorId: fx.adminId, now: JUNE_20 })
    if (!opened.ok) throw new Error(opened.code)

    const closed = await closeBooks(fx.db, { through: '2026-06-10', actorId: fx.adminId, now: JUNE_20 })
    expect(closed.ok).toBe(true)
    expect(await amendBill(fx.db, { billId: sale.billId, actorId: fx.adminId, now: JUNE_20 }))
      .toMatchObject({ ok: false, code: 'PERIOD_CLOSED' })
    const paid = await submitBill(fx.db, {
      billId: opened.billId, payments: [{ method: 'cash', amount: rupees(100) as Money }], actorId: fx.adminId, now: JUNE_20,
    })
    expect(paid).toMatchObject({ ok: false, code: 'PERIOD_CLOSED' })
    expect((await statusOf(later.billId)).docstatus).toBe(SUBMITTED)
  })
})

describe('after a day of edits, the checks of the shop find nothing wrong', () => {
  it('stock, books, the drawer and every customer account agree', async () => {
    await getOrOpenSession(fx.db, { registerId: fx.seed.registerId, userId: fx.adminId })
    /* The opening stock above is written straight to the stock ledger, with
       no voucher in the books, so the books start ₹1,000 short of the shelf.
       That is the fixture's; what is asked below is that the edits add nothing. */
    const before = (await findDiscrepancies(fx.db)).map((d) => d.detail)
    expect(before).toEqual(['The stock account in the books differs from the stock ledger by ₹1,000.00.'])
    const second = await makeCustomer(fx.db, 'Second')
    await fx.db.execute(`UPDATE customers SET credit_enforcement = 'none' WHERE id = ?`, [second])

    // A cash bill edited down, a credit bill part-paid and edited up, one
    // fully paid and edited down, one moved to another customer, and one
    // edit refused part-way.
    const cash = await sell(3, 'cash')
    const partPaid = await sell(4, 'credit', khata)
    const fullyPaid = await sell(2, 'credit', second)
    await recordPayment(fx.db, { customerId: khata, amount: rupees(150), method: 'cash', actorId: fx.adminId })
    await recordPayment(fx.db, { customerId: second, amount: rupees(200), method: 'upi', actorId: fx.adminId })
    const moved = await sell(1, 'credit', khata)
    const refusedOne = await sell(2, 'cash')

    const pay = async (billId: string, method: 'cash' | 'credit', amount: Money) => {
      const done = await submitBill(fx.db, { billId, payments: [{ method, amount }], actorId: fx.adminId, now: JUNE_20 })
      if (!done.ok) throw new Error(done.code)
    }
    await pay((await correct(cash.billId, 1, { customerId: null })).billId, 'cash', rupees(100))
    await pay((await correct(partPaid.billId, 6)).billId, 'credit', rupees(600))
    await pay((await correct(fullyPaid.billId, 1, { customerId: second })).billId, 'credit', rupees(100))
    await pay((await correct(moved.billId, 1, { customerId: second, postingDate: '2026-06-12' })).billId, 'credit', rupees(100))
    const half = await correct(refusedOne.billId, 1, { customerId: null })
    const refused = await submitBill(fx.db, {
      billId: half.billId, payments: [{ method: 'cash', amount: rupees(1) }], actorId: fx.adminId, now: JUNE_20,
    })
    expect(refused.ok).toBe(false)

    // Stock: 20 - (1 + 6 + 1 + 1 + 2 still standing) = 9, and the cache agrees with the ledger.
    expect(toUnits(await currentStock(fx.db, pen))).toBe(9)
    expect(await recomputeStock(fx.db)).toEqual([])

    // The books: balanced, nothing unposted, and each customer's ledger balance
    // is what they owe less what the shop holds for them.
    expect(await booksBalance()).toBe(0)
    expect((await postMissingGl(fx.db)).posted).toBe(0)
    for (const [who, owes, held] of [[khata, 450, 0], [second, 100, 100]] as const) {
      expect(await customerOutstanding(fx.db, who)).toBe(rupees(owes))
      expect((await advanceCredit(fx.db, who)).amount).toBe(rupees(held))
      const [gl] = await fx.db.query<{ bal: number }>(
        `SELECT COALESCE(SUM(debit) - SUM(credit), 0) AS bal FROM gl_entries WHERE party_type = 'customer' AND party_id = ?`, [who])
      expect(gl!.bal).toBe(rupees(owes - held))
    }

    // The drawer: cash in for what was sold for cash, out for what was undone.
    const [drawer] = await fx.db.query<{ net: number }>(
      `SELECT COALESCE(SUM(CASE direction WHEN 'in' THEN amount ELSE -amount END), 0) AS net
         FROM cash_movements WHERE method = 'cash' AND source_type IN ('bill', 'bill_cancel')`)
    expect(drawer!.net).toBe(rupees(100 + 200))

    // And the problems page has nothing new to say.
    expect((await findDiscrepancies(fx.db)).map((d) => d.detail)).toEqual(before)
  })
})

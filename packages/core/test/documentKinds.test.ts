import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createBill, submitBill } from '../src/services/billing.js'
import { rupees } from '../src/money.js'
import { fromUnits } from '../src/quantity.js'
import { freshDb, makeProduct, type Fixture } from './helpers.js'

/**
 * Kinds of document as rows (096). Each kind is a row its column links to; a
 * kind with no row is refused; and the rebuild that made the link kept every
 * guard the tables had, the one that makes a submitted bill final above all.
 */

let fx: Fixture
beforeEach(async () => { fx = await freshDb() })
afterEach(async () => { await fx.db.close() })

const ids = async (table: string) =>
  (await fx.db.query<{ id: string }>(`SELECT id FROM ${table} ORDER BY id`)).map((r) => r.id)

describe('kinds of document', () => {
  it('ships the kinds the product has always had', async () => {
    expect(await ids('document_kinds')).toEqual(['purchase_order', 'quotation', 'sales_order'])
    expect(await ids('stock_entry_types')).toEqual(['adjustment', 'opening', 'purchase', 'wastage'])
    expect(await ids('bill_kinds')).toEqual(['opening', 'sale'])
  })

  it('refuses a kind there is no row for', async () => {
    await expect(fx.db.execute(`UPDATE bills SET kind = 'barter' WHERE 0`)).resolves.toBeDefined()
    const pen = await makeProduct(fx.db, { name: 'Pen', baseRate: rupees(10) })
    const draft = await createBill(fx.db, { registerId: fx.seed.registerId, lines: [{ productId: pen, qty: fromUnits(1) }], actorId: fx.adminId })
    if (!draft.ok) throw new Error(draft.code)
    await expect(fx.db.execute(`UPDATE bills SET kind = 'barter' WHERE id = ?`, [draft.billId])).rejects.toThrow()
  })

  it('keeps a submitted bill final after the rebuild', async () => {
    const pen = await makeProduct(fx.db, { name: 'Pen', baseRate: rupees(10) })
    const draft = await createBill(fx.db, { registerId: fx.seed.registerId, lines: [{ productId: pen, qty: fromUnits(1) }], actorId: fx.adminId })
    if (!draft.ok) throw new Error(draft.code)
    const done = await submitBill(fx.db, { billId: draft.billId, payments: [{ method: 'cash', amount: draft.grandTotal }], actorId: fx.adminId })
    if (!done.ok) throw new Error(done.code)
    await expect(fx.db.execute(`UPDATE bills SET grand_total = 1 WHERE id = ?`, [draft.billId]))
      .rejects.toThrow(/submitted document is final/)
  })
})

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createBill } from '../src/services/billing.js'
import { rupees } from '../src/money.js'
import { fromUnits } from '../src/quantity.js'
import { freshDb, makeProduct, type Fixture } from './helpers.js'

/** Laid by 093 for two features to come: a credit bill's due date, and goods given free on a line. */

let fx: Fixture
beforeEach(async () => { fx = await freshDb() })
afterEach(async () => { await fx.db.close() })

describe('due dates and free goods', () => {
  it('are none on a bill made the way bills are made today', async () => {
    const pen = await makeProduct(fx.db, { name: 'Pen', baseRate: rupees(10) })
    const draft = await createBill(fx.db, { registerId: fx.seed.registerId, lines: [{ productId: pen, qty: fromUnits(2) }], actorId: fx.adminId })
    if (!draft.ok) throw new Error(draft.code)
    expect(await fx.db.get(`SELECT due_date FROM bills WHERE id = ?`, [draft.billId])).toEqual({ due_date: null })
    expect(await fx.db.get(`SELECT free_qty FROM bill_items WHERE bill_id = ?`, [draft.billId])).toEqual({ free_qty: 0 })
  })

  it('cannot be a negative quantity given free', async () => {
    const pen = await makeProduct(fx.db, { name: 'Pen', baseRate: rupees(10) })
    const draft = await createBill(fx.db, { registerId: fx.seed.registerId, lines: [{ productId: pen, qty: fromUnits(2) }], actorId: fx.adminId })
    if (!draft.ok) throw new Error(draft.code)
    await expect(fx.db.execute(`UPDATE bill_items SET free_qty = -1 WHERE bill_id = ?`, [draft.billId])).rejects.toThrow(/CHECK/)
  })
})

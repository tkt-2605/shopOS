import { describe, it, expect, afterEach } from 'vitest'
import { rupees } from '../src/money.js'
import { fromUnits } from '../src/quantity.js'
import { createBill, submitBill } from '../src/services/billing.js'
import { getOrOpenSession } from '../src/services/cash.js'
import { createRegister } from '../src/services/registers.js'
import { closeBooks } from '../src/services/books.js'
import { setSetting } from '../src/services/settings.js'
import { findDiscrepancies } from '../src/services/discrepancies.js'
import { BOOKS_CLOSED_TOTALS } from '../src/services/books/closedTotals.js'
import { freshDb, makeProduct, type Fixture } from './helpers.js'

/**
 * Closed books whose figures move afterwards.
 *
 * A bill dated inside closed books cannot be made on a till that knows they are
 * closed -- but one made on a till that did not know, and arriving by sync, can
 * land there. Here it is made directly with an earlier date, which is what such
 * a bill looks like when it arrives. The two-till version, over real sync, is
 * in `longSleep.test.ts`.
 */

let fx: Fixture
afterEach(async () => { await fx.db.close() })

async function bill(register: string, pen: string, day: string, units: number) {
  const now = new Date(`${day}T10:00:00`)
  const d = await createBill(fx.db, { registerId: register, lines: [{ productId: pen, qty: fromUnits(units) }], actorId: fx.adminId, now })
  if (!d.ok) throw new Error(d.code)
  const s = await submitBill(fx.db, { billId: d.billId, payments: [{ method: 'cash', amount: d.grandTotal }], actorId: fx.adminId, now })
  if (!s.ok) throw new Error(s.code)
}

const changed = async () => (await findDiscrepancies(fx.db)).filter((d) => d.kind === 'closed_books_changed')

async function aShop() {
  fx = await freshDb()
  const pen = await makeProduct(fx.db, { name: 'Pen', baseRate: rupees(100), taxRateBp: 0 })
  const back = await createRegister(fx.db, { name: 'Back counter', prefix: 'BC', actorId: fx.adminId })
  if (!back.ok) throw new Error(back.code)
  for (const r of [fx.seed.registerId, back.registerId]) {
    await getOrOpenSession(fx.db, { registerId: r, userId: fx.adminId, now: new Date('2026-11-01T09:00:00') })
  }
  await bill(fx.seed.registerId, pen, '2026-11-10', 2)
  await bill(back.registerId, pen, '2026-11-12', 1)
  return { pen, back: back.registerId }
}

describe('closed books that change afterwards', () => {
  it('says nothing when the books are only closed', async () => {
    await aShop()
    const r = await closeBooks(fx.db, { through: '2026-11-30', actorId: fx.adminId, now: new Date('2026-12-05T10:00:00') })
    expect(r.ok).toBe(true)
    expect(await changed()).toEqual([])
  })

  it('names the counter and the money when a bill lands inside them, and is cleared by closing again', async () => {
    const { pen, back } = await aShop()
    await closeBooks(fx.db, { through: '2026-11-30', actorId: fx.adminId, now: new Date('2026-12-05T10:00:00') })
    await bill(back, pen, '2026-11-25', 3) // what a cut-off counter's bill looks like when it arrives

    const [found] = await changed()
    expect(found?.title).toBe('The books closed through 2026-11-30 changed after they were closed')
    expect(found?.area).toBe('books')
    expect(found?.amount).toBe(rupees(300))
    expect(found?.detail).toContain('Back counter: 1 bill(s) became 2, ₹300.00 more')
    expect(found?.detail).not.toContain('Main')

    await closeBooks(fx.db, { through: '2026-11-30', actorId: fx.adminId, now: new Date('2026-12-10T10:00:00') })
    expect(await changed(), 'closing again records the new figures').toEqual([])
  })

  it('says nothing for books closed before their totals were kept, or once reopened', async () => {
    const { pen, back } = await aShop()
    await closeBooks(fx.db, { through: '2026-11-30', actorId: fx.adminId, now: new Date('2026-12-05T10:00:00') })
    await setSetting(fx.db, BOOKS_CLOSED_TOTALS, '', new Date().toISOString()) // as a close from 0.8.5 or earlier left it
    await bill(back, pen, '2026-11-25', 3)
    expect(await changed()).toEqual([])

    await closeBooks(fx.db, { through: '2026-11-30', actorId: fx.adminId, now: new Date('2026-12-06T10:00:00') })
    await bill(back, pen, '2026-11-26', 1)
    expect((await changed()).length).toBe(1)
    await closeBooks(fx.db, { through: null, actorId: fx.adminId, now: new Date('2026-12-07T10:00:00') })
    expect(await changed(), 'reopened books have nothing to have changed from').toEqual([])
  })
})

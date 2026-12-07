import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { postMovement } from '../src/services/stock.js'
import { pointsAtNothing } from '../src/services/discrepancies/pointsAtNothing.js'
import { newId } from '../src/ids.js'
import { rupees, type Money } from '../src/money.js'
import { fromUnits } from '../src/quantity.js'
import { freshDb, makeProduct, type Fixture } from './helpers.js'

/**
 * Stock has a place (090): one, Shop, on every movement, laid now so godowns
 * can come later as rows and screens rather than a change tills cannot sync
 * across.
 */

let fx: Fixture
beforeEach(async () => { fx = await freshDb() })
afterEach(async () => { await fx.db.close() })

const placeProblems = async () =>
  (await pointsAtNothing(fx.db)).filter((d) => JSON.stringify(d).includes('a place stock is kept'))

describe('where stock is', () => {
  it('is one place, Shop, alike on every till', async () => {
    expect(await fx.db.query(`SELECT id, name, created_at FROM locations`))
      .toEqual([{ id: 'shop', name: 'Shop', created_at: '2026-12-08T00:00:00.000Z' }])
  })

  it('is written on every movement without the code that posts it saying so', async () => {
    const p = await makeProduct(fx.db, { name: 'Pen' })
    await fx.db.transaction(async (tx) => {
      await postMovement(tx, {
        productId: p, qtyChange: fromUnits(5), unitCost: rupees(5) as Money,
        voucherType: 'opening', voucherId: newId(), postingDate: '2026-12-08',
      })
    })
    expect(await fx.db.query(`SELECT location_id FROM stock_ledger WHERE product_id = ?`, [p])).toEqual([{ location_id: 'shop' }])
    expect(await placeProblems()).toEqual([])
  })

  it('is held to the list of places by the Problems page', async () => {
    const p = await makeProduct(fx.db, { name: 'Pen' })
    await fx.db.transaction(async (tx) => {
      await postMovement(tx, {
        productId: p, qtyChange: fromUnits(5), unitCost: rupees(5) as Money,
        voucherType: 'opening', voucherId: newId(), postingDate: '2026-12-08',
      })
    })
    await fx.db.execute(`UPDATE sync_state SET applying = 1 WHERE id = 1`)
    await fx.db.execute(`INSERT INTO stock_ledger (id, product_id, posting_date, qty_change, unit_cost, balance_qty, voucher_type, voucher_id, created_at, location_id)
      VALUES ('far', ?, '2026-12-08', 10000, 500, 60000, 'opening', 'v2', '2026-12-08T10:00:00Z', 'godown')`, [p])
    await fx.db.execute(`UPDATE sync_state SET applying = 0 WHERE id = 1`)
    expect(await placeProblems()).toHaveLength(1)
  })
})

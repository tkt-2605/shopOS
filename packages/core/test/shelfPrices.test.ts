import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { rupees, type Money } from '../src/money.js'
import { fromUnits, toUnits } from '../src/quantity.js'
import { createStockEntry, submitStockEntry, type StockEntryLineInput, type StockEntryType } from '../src/services/stockEntry.js'
import { createBill, submitBill } from '../src/services/billing.js'
import { shelfPricesFor, movePrice, setPriceRate, priceMoves } from '../src/services/shelfPrices.js'
import { batchIdFor, UNBATCHED_PICK } from '../src/domain/batches.js'
import { currentStock } from '../src/services/stock.js'
import { setDeviceId } from '../src/device.js'
import { freshDb, emptyDb, makeProduct, type Fixture } from './helpers.js'
import { TILL_A, TILL_B, as, pull } from './twoTills.js'

/**
 * Prices on the shelf, put right from the item page (070). Ball Pen (black)
 * on till 1, 15 Dec: 138 at the item's ₹10 and 50 printed ₹12.
 */

let fx: Fixture
let pen: string
const AT12 = () => batchIdFor(pen, 'MRP 12.00')
const ctx = () => ({ actorId: fx.adminId })

beforeEach(async () => {
  fx = await freshDb()
  pen = await makeProduct(fx.db, { name: 'Ball Pen (black)', baseRate: rupees(10), taxRateBp: 0 })
  await fx.db.execute(`UPDATE products SET mrp = ? WHERE id = ?`, [rupees(10), pen])
  await stock('purchase', [{ qty: fromUnits(138) }])
  await stock('purchase', [{ qty: fromUnits(50), mrp: rupees(12), saleRate: rupees(12) }])
})

afterEach(async () => {
  setDeviceId(null)
  await fx.db.close()
})

async function stock(entryType: StockEntryType, lines: Omit<StockEntryLineInput, 'productId'>[]) {
  const entry = await createStockEntry(fx.db, {
    entryType, lines: lines.map((l) => ({ productId: pen, unitCost: rupees(5), ...l })), actorId: fx.adminId,
  })
  if (!entry.ok) throw new Error(entry.code)
  const done = await submitStockEntry(fx.db, { entryId: entry.entryId, actorId: fx.adminId })
  if (!done.ok) throw new Error(done.code)
}

const shelf = async (db = fx.db) =>
  (await shelfPricesFor(db, pen)).map((p) => [p.mrp === null ? null : p.mrp / 100, p.rate / 100, toUnits(p.balance), p.itemPrice])

describe('the prices on the shelf', () => {
  it('lists the item’s own first, then the others', async () => {
    expect(await shelf()).toEqual([[10, 10, 138, true], [12, 12, 50, false]])
  })

  it('lists the item’s own even with nothing at it, as somewhere to move packs back to', async () => {
    const draft = await createBill(fx.db, { registerId: fx.seed.registerId, lines: [{ productId: pen, qty: fromUnits(138) }], actorId: fx.adminId })
    if (!draft.ok) throw new Error(draft.code)
    expect((await submitBill(fx.db, { billId: draft.billId, payments: [{ method: 'cash', amount: draft.grandTotal }], actorId: fx.adminId })).ok).toBe(true)
    expect(await shelf()).toEqual([[10, 10, 0, true], [12, 12, 50, false]])
  })
})

describe('moving packs between prices', () => {
  it('to a new MRP: packs found printed ₹15 come out of the item’s own stock', async () => {
    const moved = await movePrice(fx.db, ctx(), { productId: pen, from: UNBATCHED_PICK, to: { mrp: rupees(15) }, qty: fromUnits(10) })
    expect(moved.ok).toBe(true)
    expect(await shelf()).toEqual([[10, 10, 128, true], [12, 12, 50, false], [15, 10, 10, false]])
    // The shelf as a whole did not change.
    expect(toUnits(await currentStock(fx.db, pen))).toBe(188)
  })

  it('back to the item’s own price: the ₹12 packs sold at ₹10 from now on, and the price is gone', async () => {
    const moved = await movePrice(fx.db, ctx(), { productId: pen, from: AT12(), to: { pick: UNBATCHED_PICK }, qty: fromUnits(50) })
    expect(moved.ok).toBe(true)
    expect(await shelf()).toEqual([[10, 10, 188, true]])
  })

  it('onto a price already there lands in its batch, not a second one', async () => {
    await movePrice(fx.db, ctx(), { productId: pen, from: UNBATCHED_PICK, to: { mrp: rupees(12), rate: rupees(12) }, qty: fromUnits(8) })
    expect(await shelf()).toEqual([[10, 10, 130, true], [12, 12, 58, false]])
  })

  it('refuses more than the price holds, nothing, and the same price', async () => {
    expect(await movePrice(fx.db, ctx(), { productId: pen, from: AT12(), to: { pick: UNBATCHED_PICK }, qty: fromUnits(51) }))
      .toMatchObject({ ok: false, code: 'MORE_THAN_HELD' })
    expect(await movePrice(fx.db, ctx(), { productId: pen, from: AT12(), to: { pick: UNBATCHED_PICK }, qty: fromUnits(0) }))
      .toMatchObject({ ok: false, code: 'ZERO_QTY' })
    expect(await movePrice(fx.db, ctx(), { productId: pen, from: AT12(), to: { mrp: rupees(12), rate: rupees(12) }, qty: fromUnits(1) }))
      .toMatchObject({ ok: false, code: 'SAME_PRICE' })
    expect(await shelf()).toEqual([[10, 10, 138, true], [12, 12, 50, false]])
  })

  it('refuses a rate above the MRP', async () => {
    expect(await movePrice(fx.db, ctx(), { productId: pen, from: UNBATCHED_PICK, to: { mrp: rupees(9), rate: rupees(10) }, qty: fromUnits(1) }))
      .toMatchObject({ ok: false, code: 'ABOVE_MRP' })
  })

  it('asks before a new price that sells below cost, and goes ahead when allowed', async () => {
    const asked = await movePrice(fx.db, ctx(), { productId: pen, from: UNBATCHED_PICK, to: { mrp: rupees(4) }, qty: fromUnits(1) })
    expect(asked).toMatchObject({ ok: false, code: 'BELOW_COST' })
    const done = await movePrice(fx.db, ctx(), { productId: pen, from: UNBATCHED_PICK, to: { mrp: rupees(4) }, qty: fromUnits(1), allowBelowCost: true })
    expect(done.ok).toBe(true)
  })

  it('is kept as history: who, how many, from and to', async () => {
    await movePrice(fx.db, ctx(), { productId: pen, from: AT12(), to: { pick: UNBATCHED_PICK }, qty: fromUnits(5) })
    const [move] = await priceMoves(fx.db, pen)
    expect(toUnits(move!.qty)).toBe(5)
    expect(move!.from).toMatchObject({ mrp: rupees(12) })
    expect(move!.to).toBeNull()
  })
})

describe('the rate of a price', () => {
  it('changes for that price only, and the next bill at it charges the new rate', async () => {
    expect((await setPriceRate(fx.db, ctx(), { productId: pen, pick: AT12(), rate: rupees(11) })).ok).toBe(true)
    expect(await shelf()).toEqual([[10, 10, 138, true], [12, 11, 50, false]])
    const draft = await createBill(fx.db, {
      registerId: fx.seed.registerId, lines: [{ productId: pen, qty: fromUnits(2), batchId: AT12() }], actorId: fx.adminId,
    })
    if (!draft.ok) throw new Error(draft.code)
    expect(draft.grandTotal).toBe(rupees(22))
  })

  it('is refused above the MRP, for the item’s own price, and when it is nothing', async () => {
    expect(await setPriceRate(fx.db, ctx(), { productId: pen, pick: AT12(), rate: rupees(13) })).toMatchObject({ ok: false, code: 'ABOVE_MRP' })
    expect(await setPriceRate(fx.db, ctx(), { productId: pen, pick: UNBATCHED_PICK, rate: rupees(9) })).toMatchObject({ ok: false, code: 'ITEM_PRICE' })
    expect(await setPriceRate(fx.db, ctx(), { productId: pen, pick: AT12(), rate: 0 as Money })).toMatchObject({ ok: false, code: 'BAD_RATE' })
  })

  it('asks before selling below cost', async () => {
    expect(await setPriceRate(fx.db, ctx(), { productId: pen, pick: AT12(), rate: rupees(3) })).toMatchObject({ ok: false, code: 'BELOW_COST' })
  })
})

describe('written off at a price', () => {
  it('a wastage line from the ₹12 packs takes them from that price', async () => {
    await stock('wastage', [{ qty: fromUnits(2), batchNo: 'MRP 12.00' }])
    expect(await shelf()).toEqual([[10, 10, 138, true], [12, 12, 48, false]])
  })
})

describe('on the other till', () => {
  it('a move and a rate change arrive with the next sync', async () => {
    const b = { id: TILL_B, db: await emptyDb() }
    const a = { id: TILL_A, db: fx.db }
    try {
      await as(TILL_A, async () => {
        await movePrice(fx.db, ctx(), { productId: pen, from: UNBATCHED_PICK, to: { mrp: rupees(15) }, qty: fromUnits(10) })
        await setPriceRate(fx.db, ctx(), { productId: pen, pick: AT12(), rate: rupees(11) })
      })
      await pull(b, a)
      expect(await as(TILL_B, () => shelf(b.db))).toEqual([[10, 10, 128, true], [12, 11, 50, false], [15, 10, 10, false]])
    } finally {
      await b.db.close()
    }
  })
})

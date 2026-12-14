import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { rupees } from '../src/money.js'
import { fromUnits, toUnits } from '../src/quantity.js'
import { createStockEntry, submitStockEntry, type StockEntryLineInput } from '../src/services/stockEntry.js'
import { createBill, submitBill } from '../src/services/billing.js'
import { batchesOf } from '../src/services/batches.js'
import { priceSplitsOf, shelfPricesOf } from '../src/services/batchSale.js'
import { allocateAtPrice, batchIdFor, UNBATCHED_PICK, type PricedBatch } from '../src/domain/batches.js'
import { freshDb, makeProduct, type Fixture } from './helpers.js'

/**
 * A line sells only the packs at its own price (070). Till 1, 14 Dec: Ball Pen
 * (black) had 138 at ₹10 and 50 printed ₹12; one line of 188 at ₹10 took all
 * of them, the ₹12 packs at ₹10. Now that line is refused until it is split.
 */

let fx: Fixture
let product: string
const NEW = () => batchIdFor(product, 'MRP 12.00')

beforeEach(async () => {
  fx = await freshDb()
  product = await makeProduct(fx.db, { name: 'Ball Pen (black)', baseRate: rupees(10), taxRateBp: 0 })
  await fx.db.execute(`UPDATE products SET mrp = ? WHERE id = ?`, [rupees(10), product])
  await receive([{ qty: fromUnits(138) }])
  await receive([{ qty: fromUnits(50), mrp: rupees(12), saleRate: rupees(12) }])
})

afterEach(async () => {
  await fx.db.close()
})

async function receive(lines: Omit<StockEntryLineInput, 'productId'>[]) {
  const entry = await createStockEntry(fx.db, {
    entryType: 'purchase',
    lines: lines.map((l) => ({ productId: product, unitCost: rupees(5), ...l })),
    actorId: fx.adminId,
  })
  if (!entry.ok) throw new Error(entry.code)
  const done = await submitStockEntry(fx.db, { entryId: entry.entryId, actorId: fx.adminId })
  if (!done.ok) throw new Error(done.code)
}

async function sell(lines: { units: number; batchId?: string }[]) {
  const draft = await createBill(fx.db, {
    registerId: fx.seed.registerId,
    lines: lines.map((l) => ({ productId: product, qty: fromUnits(l.units), ...(l.batchId ? { batchId: l.batchId } : {}) })),
    actorId: fx.adminId,
  })
  if (!draft.ok) throw new Error(draft.code)
  const done = await submitBill(fx.db, {
    billId: draft.billId, payments: [{ method: 'cash', amount: draft.grandTotal }], actorId: fx.adminId,
  })
  return { draft, done }
}

const balances = async () =>
  Object.fromEntries((await batchesOf(fx.db, product)).map((b) => [b.batchNo, toUnits(b.balance)]))

describe('a line that wants more than its own price holds', () => {
  it('is refused, saying what the price holds and what else is on the shelf', async () => {
    const { draft, done } = await sell([{ units: 188 }])
    expect(draft.grandTotal).toBe(rupees(1880))
    expect(done.ok).toBe(false)
    if (done.ok || done.code !== 'PRICE_SPLIT') throw new Error('expected PRICE_SPLIT')
    const [split] = done.splits
    expect(toUnits(split!.available)).toBe(138)
    expect(toUnits(split!.wanted)).toBe(188)
    expect(split!.others.map((o) => [o.pick, o.mrp, o.rate, toUnits(o.balance)])).toEqual([[NEW(), rupees(12), rupees(12), 50]])
    // Nothing left the shelf.
    expect(await balances()).toEqual({ 'MRP 12.00': 50 })
  })

  it('goes through split: 138 at ₹10 and 50 at ₹12, each out of its own packs', async () => {
    const { draft, done } = await sell([{ units: 138 }, { units: 50, batchId: NEW() }])
    expect(done.ok).toBe(true)
    expect(draft.grandTotal).toBe(rupees(1380 + 600))
    expect(await balances()).toEqual({ 'MRP 12.00': 0 })
  })

  it('the ₹12 line is held to its own packs too', async () => {
    const { done } = await sell([{ units: 60, batchId: NEW() }])
    if (done.ok || done.code !== 'PRICE_SPLIT') throw new Error('expected PRICE_SPLIT')
    expect(toUnits(done.splits[0]!.available)).toBe(50)
    expect(done.splits[0]!.others.map((o) => [o.pick, toUnits(o.balance)])).toEqual([[UNBATCHED_PICK, 138]])
  })

  it('two lines at ₹10 share the 138 between them', async () => {
    const splits = await priceSplitsOf(fx.db, [
      { lineId: 'a', productId: product, qty: fromUnits(100) },
      { lineId: 'b', productId: product, qty: fromUnits(50) },
    ], '2026-12-15')
    expect([...splits.keys()]).toEqual(['b'])
    expect(toUnits(splits.get('b')!.available)).toBe(38)
  })

  it('sells short as before once no other price has stock', async () => {
    expect((await sell([{ units: 50, batchId: NEW() }])).done.ok).toBe(true)
    const { done } = await sell([{ units: 150 }])
    expect(done.ok).toBe(true)
    expect(await balances()).toEqual({ 'MRP 12.00': 0 })
  })

  it('an ordinary sale within the price is untouched', async () => {
    const { done } = await sell([{ units: 5 }])
    expect(done.ok).toBe(true)
    expect(await balances()).toEqual({ 'MRP 12.00': 50 })
  })
})

describe('the item list', () => {
  it('shows every price the item is on the shelf at, and how many at each', async () => {
    const prices = await shelfPricesOf(fx.db)
    expect(prices.get(product)!.map((c) => [c.mrp, toUnits(c.balance)])).toEqual([[rupees(10), 138], [rupees(12), 50]])
  })

  it('says nothing once the shelf is back to one price', async () => {
    await sell([{ units: 50, batchId: NEW() }])
    expect((await shelfPricesOf(fx.db)).has(product)).toBe(false)
  })
})

describe('allocateAtPrice, without a database', () => {
  const item = { mrp: rupees(10), rate: rupees(10) }
  const batch = (id: string, units: number, mrp: number | null, expiryDate: string | null = null): PricedBatch => ({
    batchId: id, batchNo: id, expiryDate, balance: fromUnits(units), mrp: mrp === null ? null : rupees(mrp), rate: null,
  })

  it('never reaches into a batch at another price', () => {
    const plan = allocateAtPrice([batch('new', 50, 12)], fromUnits(138), item, fromUnits(188), { today: '2026-12-15' })
    expect(plan.takes).toEqual([])
    expect(toUnits(plan.fromUnbatched)).toBe(138)
    expect(plan.split?.others.map((o) => o.pick)).toEqual(['new'])
  })

  it('is allocate unchanged for batches with no price of their own', () => {
    const plan = allocateAtPrice([batch('b1', 5, null, '2027-01-01')], fromUnits(3), item, fromUnits(7), { today: '2026-12-15' })
    expect(plan.takes.map((t) => [t.batchId, toUnits(t.qty)])).toEqual([['b1', 5]])
    expect(toUnits(plan.unbatched)).toBe(2)
    expect(plan.split).toBeNull()
  })

  it('counts a batch printing the item’s own MRP as the item’s price', () => {
    const plan = allocateAtPrice([batch('same', 10, 10)], fromUnits(5), item, fromUnits(12), { today: '2026-12-15' })
    expect(plan.split).toBeNull()
    expect(toUnits(plan.unbatched)).toBe(5)
  })
})

import { isNotNull, or } from 'drizzle-orm'
import type { SqlDriver } from '../db/driver.js'
import { q, schema } from '../db/q.js'
import { type Qty, negQty, subQty } from '../quantity.js'
import {
  allocateAtPrice, unbatchedOf,
  type PricedAllocation, type PriceSplit, type ShelfPrice,
} from '../domain/batches.js'
import { batchesOf, itemPrice, moveBatch, productsWithBatches, type BatchRow } from './batches.js'
import { currentStock } from './stock.js'
import { shelfPricesFor, type PriceOnShelf } from './shelfPrices.js'

/**
 * Selling out of batches when some carry a price of their own (070): a line
 * takes only the packs at its own price (`allocateAtPrice`), says when it
 * wants more than that price holds, and the item list says which prices the
 * shelf holds. Beside `batches.ts`, which keeps the batches themselves.
 */

export interface SaleLine {
  lineId: string
  productId: string
  /** Base units. */
  qty: Qty
  pick?: string | null
}

/**
 * Takes a bill's lines out of their batches. Must run before the bill's own
 * stock movements, because stock no batch accounts for is read off the shelf
 * as it stood.
 *
 * Only products that have ever had a batch are looked at, so a shop that has
 * never used batches pays one indexed query per bill and nothing more.
 */
export async function issueForSale(
  tx: SqlDriver,
  input: {
    voucherType: string
    voucherId: string
    postingDate: string
    userId: string | null
    lines: readonly SaleLine[]
  },
): Promise<void> {
  const plans = await planIssue(tx, input.lines, input.postingDate)
  for (const line of input.lines) {
    for (const take of plans.get(line.lineId)?.takes ?? []) {
      await moveBatch(tx, {
        batchId: take.batchId,
        productId: line.productId,
        qtyChange: negQty(take.qty),
        voucherType: input.voucherType,
        voucherId: input.voucherId,
        voucherLineId: line.lineId,
        postingDate: input.postingDate,
        userId: input.userId,
      })
    }
  }
}

/**
 * The lines of a sale that want more than their own price holds while another
 * price has stock (`allocateAtPrice`), by line id. Empty when every line can
 * be sold as it stands. Asked by `submitBill` before any money is taken, and
 * by the counter to say it on the line.
 */
export async function priceSplitsOf(
  db: SqlDriver,
  lines: readonly SaleLine[],
  today: string,
): Promise<Map<string, PriceSplit>> {
  const splits = new Map<string, PriceSplit>()
  for (const [lineId, plan] of await planIssue(db, lines, today)) if (plan.split) splits.set(lineId, plan.split)
  return splits
}

/**
 * Which batches each line of a sale comes out of, in order, without writing.
 *
 * Held in memory across lines, so two lines of one product do not both take
 * the same pack, and a line split by price finds the stock the line before it
 * left. Items that have never had a batch are not planned at all.
 */
async function planIssue(
  db: SqlDriver,
  lines: readonly SaleLine[],
  today: string,
): Promise<Map<string, PricedAllocation>> {
  const plans = new Map<string, PricedAllocation>()
  const batched = await productsWithBatches(db, lines.map((l) => l.productId))
  if (batched.size === 0) return plans

  const pools = new Map<string, { pool: BatchRow[]; unbatched: Qty; item: ShelfPrice }>()
  for (const line of lines) {
    if (!batched.has(line.productId)) continue
    let held = pools.get(line.productId)
    if (!held) {
      const pool = await batchesOf(db, line.productId)
      held = { pool, unbatched: unbatchedOf(await currentStock(db, line.productId), pool), item: await itemPrice(db, line.productId) }
      pools.set(line.productId, held)
    }

    const plan = allocateAtPrice(held.pool, held.unbatched, held.item, line.qty, { today, pick: line.pick ?? null })
    plans.set(line.lineId, plan)
    for (const take of plan.takes) {
      const batch = held.pool.find((b) => b.batchId === take.batchId)!
      batch.balance = subQty(batch.balance, take.qty)
    }
    held.unbatched = subQty(held.unbatched, plan.fromUnbatched)
  }
  return plans
}

/**
 * Every item the shelf holds at a price other than its own (070), with each
 * price it is there at (`shelfPricesFor`): the item's own while any of it is
 * left, then the others. For the item list, which otherwise shows one MRP and
 * one count for packs printed at two.
 *
 * Asked only of items with a priced batch, which in a shop is a handful.
 */
export async function shelfPricesOf(db: SqlDriver): Promise<Map<string, PriceOnShelf[]>> {
  const rows = await q(db)
    .selectDistinct({ productId: schema.batches.productId })
    .from(schema.batches)
    .where(or(isNotNull(schema.batches.mrp), isNotNull(schema.batches.rate)))
  const found = new Map<string, PriceOnShelf[]>()
  for (const { productId } of rows) {
    const prices = await shelfPricesFor(db, productId)
    if (prices.some((p) => !p.itemPrice)) found.set(productId, prices.filter((p) => !p.itemPrice || p.balance > 0))
  }
  return found
}

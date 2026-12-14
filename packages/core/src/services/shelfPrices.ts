import { and, desc, eq, inArray } from 'drizzle-orm'
import type { SqlDriver } from '../db/driver.js'
import { q, schema } from '../db/q.js'
import { newId } from '../ids.js'
import { businessDate } from '../dates.js'
import { type Qty, QTY_ZERO, negQty, qty, subQty } from '../quantity.js'
import type { Money } from '../money.js'
import {
  fefo, priceChoices, priceOfBatch, samePrice, unbatchedOf, UNBATCHED_PICK, type ShelfPrice,
} from '../domain/batches.js'
import { requirePermission } from '../integrity/permissions.js'
import { writeAudit, type AuditContext } from '../integrity/audit.js'
import { batchesOf, ensureBatch, incomingPrice, itemPrice, moveBatch, type BatchRow } from './batches.js'
import { belowCostRefusal, priceToCheck, type BelowCostRefusal } from './belowCost.js'
import { currentStock } from './stock.js'

/**
 * The prices an item is on the shelf at, and putting them right (070).
 *
 * A price is either the item's own -- the stock with no batch, sold at the
 * rate and MRP on the item -- or a batch that carries an MRP and rate of its
 * own, made when a delivery came in printed at another MRP. A price's stock is
 * the sum of its batch movements; the item's own is what the batches do not
 * account for (`unbatchedOf`). Nothing here is a new table: a price is changed
 * on its batch row, and packs are moved between prices by batch movements of
 * kind `price_move`, which sync like every other movement.
 *
 * An MRP is what is printed on the pack, so it is never edited in place: packs
 * entered at the wrong MRP are moved to the right one. A price with nothing
 * left drops out of every list by itself.
 */

/** One price on the shelf, as the item page lists it. */
export interface PriceOnShelf {
  /** `UNBATCHED_PICK` for the item's own price; otherwise the batch to sell out of first. */
  pick: string
  /** Every batch at this price, soonest expiry first. Empty for the item's own stock alone. */
  batchIds: string[]
  /** Their batch numbers, in the same order: what a stock entry line names to take packs out of this price. */
  batchNos: string[]
  mrp: Money | null
  /** Per base unit, tax inside. */
  rate: Money
  balance: Qty
  /** The item's own price: changed on the Price & tax tab, not here. */
  itemPrice: boolean
  /** When the first batch at this price was made; null for the item's own. */
  since: string | null
}

/**
 * Every price the item is on the shelf at: its own first, then the others,
 * cheapest MRP first. The item's own is listed even with nothing at it, as the
 * place packs can be moved back to; another price is listed only while it
 * holds stock.
 */
export async function shelfPricesFor(db: SqlDriver, productId: string): Promise<PriceOnShelf[]> {
  const pool = await batchesOf(db, productId)
  const item = await itemPrice(db, productId)
  const plain = unbatchedOf(await currentStock(db, productId), pool)
  const since = await batchDates(db, pool.map((b) => b.batchId))
  const at = (price: ShelfPrice) => pool.filter((b) => samePrice(priceOfBatch(b, item), price)).sort(fefo)

  const own: PriceOnShelf = {
    pick: UNBATCHED_PICK, batchIds: at(item).map((b) => b.batchId), batchNos: at(item).map((b) => b.batchNo), mrp: item.mrp, rate: item.rate,
    balance: plain, itemPrice: true, since: null,
  }
  const others: PriceOnShelf[] = []
  for (const choice of priceChoices(pool, plain, item)) {
    if (samePrice(choice, item)) {
      own.balance = choice.balance
      continue
    }
    const batches = at(choice)
    others.push({
      pick: choice.pick, batchIds: batches.map((b) => b.batchId), batchNos: batches.map((b) => b.batchNo), mrp: choice.mrp, rate: choice.rate,
      balance: choice.balance, itemPrice: false,
      since: batches.map((b) => since.get(b.batchId) ?? '').filter(Boolean).sort()[0] ?? null,
    })
  }
  return [own, ...others]
}

async function batchDates(db: SqlDriver, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const rows = await q(db).select({ id: schema.batches.id, createdAt: schema.batches.createdAt })
    .from(schema.batches).where(inArray(schema.batches.id, ids))
  return new Map(rows.map((r) => [r.id, r.createdAt]))
}

export type MovePriceResult =
  | { ok: true; moved: Qty }
  | { ok: false; code: 'ZERO_QTY' | 'UNKNOWN_PRICE' | 'SAME_PRICE' | 'NO_MRP' }
  | { ok: false; code: 'MORE_THAN_HELD'; held: Qty }
  | { ok: false; code: 'ABOVE_MRP'; mrp: Money }
  | BelowCostRefusal

/** Where packs are moved to: a price already on the shelf, or one by its MRP and rate. */
export type PriceTarget = { pick: string } | { mrp: Money; rate?: Money | null }

/**
 * Moves packs from one price to another: packs found printed at another MRP,
 * an MRP typed wrong at Stock In, or a price the shop wants to sell at the
 * item's own from now on. The quantity on hand and its value do not change;
 * only which price the packs are sold at.
 */
export async function movePrice(
  db: SqlDriver,
  ctx: AuditContext & { actorId: string },
  input: { productId: string; from: string; to: PriceTarget; qty: Qty; allowBelowCost?: boolean; now?: Date },
): Promise<MovePriceResult> {
  await requirePermission(db, ctx.actorId, 'stock_entry', 'submit')
  if (input.qty <= 0) return { ok: false, code: 'ZERO_QTY' }
  const prices = await shelfPricesFor(db, input.productId)
  const from = prices.find((p) => p.pick === input.from)
  if (!from) return { ok: false, code: 'UNKNOWN_PRICE' }
  if (input.qty > from.balance) return { ok: false, code: 'MORE_THAN_HELD', held: from.balance }

  /* The target, by price. A new MRP at the item's own price is the item's
     own stock (`incomingPrice` answers null), never a batch of its own. */
  let target: { price: ShelfPrice; batch: { batchNo: string; mrp: Money | null; rate: Money | null } | null; batchId: string | null }
  if ('pick' in input.to) {
    const pick = input.to.pick
    const found = prices.find((p) => p.pick === pick)
    if (!found) return { ok: false, code: 'UNKNOWN_PRICE' }
    target = { price: found, batch: null, batchId: found.itemPrice ? null : pick }
  } else {
    if (input.to.mrp === null || input.to.mrp <= 0) return { ok: false, code: 'NO_MRP' }
    const rate = input.to.rate ?? null
    if (rate !== null && rate > input.to.mrp) return { ok: false, code: 'ABOVE_MRP', mrp: input.to.mrp }
    const priced = await incomingPrice(db, input.productId, input.to.mrp, rate)
    const item = prices.find((p) => p.itemPrice)!
    target = priced
      ? { price: { mrp: priced.mrp, rate: priced.rate ?? item.rate }, batch: priced, batchId: null }
      : { price: item, batch: null, batchId: null }
    const existing = prices.find((p) => samePrice(p, target.price))
    if (existing && !existing.itemPrice) target = { price: existing, batch: null, batchId: existing.pick }
  }
  if (samePrice(from, target.price)) return { ok: false, code: 'SAME_PRICE' }

  const moveId = newId()
  /* Only a price being made here is asked about: one already on the shelf
     was asked about when it was made, or when its rate was last changed. */
  if (target.batch) {
    const under = await belowCostOf(db, ctx, input.productId, target.price.rate, moveId, input.allowBelowCost === true)
    if (under) return under
  }

  const now = input.now ?? new Date()
  const postingDate = businessDate(now)
  const pool = await batchesOf(db, input.productId)
  await db.transaction(async (tx) => {
    const post = (batchId: string, change: Qty) => moveBatch(tx, {
      batchId, productId: input.productId, qtyChange: change, voucherType: 'price_move', voucherId: moveId,
      voucherLineId: null, postingDate, userId: ctx.actorId,
    })

    /* Out of the source: the item's own stock needs no movement (it is what
       the batches do not hold), except where batches at the item's price
       hold some of it, which are drawn after the plain stock. */
    let left = input.qty
    const plainHeld = from.itemPrice ? subQty(from.balance, held(pool, from.batchIds)) : QTY_ZERO
    left = subQty(left, (plainHeld < left ? plainHeld : left) as Qty)
    for (const batchId of from.batchIds) {
      if (left <= 0) break
      const balance = pool.find((b) => b.batchId === batchId)?.balance ?? QTY_ZERO
      const take = (balance < left ? balance : left) as Qty
      if (take > 0) await post(batchId, negQty(take))
      left = subQty(left, take)
    }

    /* Into the target: nothing for the item's own price; otherwise its batch,
       made now for a new MRP. */
    let into = target.batchId
    if (target.batch) {
      into = await ensureBatch(tx, {
        productId: input.productId, batchNo: target.batch.batchNo, expiryDate: null, now,
        mrp: target.batch.mrp, rate: target.batch.rate,
      })
    }
    if (into) await post(into, input.qty)

    await writeAudit(tx, ctx, {
      entity: 'batches', entityId: into ?? from.pick, action: 'update', before: null,
      after: { price_move: `${input.qty / 10_000} from ${label(from)} to ${label(target.price)}`, product_id: input.productId },
    })
  })
  return { ok: true, moved: input.qty }
}

const held = (pool: readonly BatchRow[], ids: readonly string[]): Qty =>
  qty(pool.filter((b) => ids.includes(b.batchId) && b.balance > 0).reduce((s, b) => s + b.balance, 0))

const label = (p: ShelfPrice) => (p.mrp !== null ? `MRP ${(p.mrp / 100).toFixed(2)}` : `${(p.rate / 100).toFixed(2)}`)

async function belowCostOf(
  db: SqlDriver, ctx: AuditContext, productId: string, rate: Money, entityId: string, allow: boolean,
): Promise<BelowCostRefusal | null> {
  const [item] = await q(db)
    .select({ name: schema.products.name, taxRateBp: schema.products.taxRateBp, cessRateBp: schema.products.cessRateBp })
    .from(schema.products).where(eq(schema.products.id, productId))
  if (!item) return null
  const price = await priceToCheck(db, { productId, name: item.name, rate, includesTax: true, taxRateBp: item.taxRateBp, cessRateBp: item.cessRateBp })
  return belowCostRefusal(db, ctx, [price], { allow, entity: 'batches', entityId })
}

export type SetPriceRateResult =
  | { ok: true }
  | { ok: false; code: 'UNKNOWN_PRICE' | 'ITEM_PRICE' | 'BAD_RATE' | 'SAME_PRICE' }
  | { ok: false; code: 'ABOVE_MRP'; mrp: Money }
  | BelowCostRefusal

/**
 * The selling rate of a price on the shelf other than the item's own: the ₹12
 * packs sold at ₹11. Every batch at that price takes it, so they stay one
 * price. The item's own rate is the Price & tax tab's. Bills already made keep
 * what they charged; a bill on screen is priced again when it next changes.
 */
export async function setPriceRate(
  db: SqlDriver,
  ctx: AuditContext & { actorId: string },
  input: { productId: string; pick: string; rate: Money; allowBelowCost?: boolean; now?: Date },
): Promise<SetPriceRateResult> {
  await requirePermission(db, ctx.actorId, 'product', 'write')
  if (!Number.isInteger(input.rate) || input.rate <= 0) return { ok: false, code: 'BAD_RATE' }
  const prices = await shelfPricesFor(db, input.productId)
  const price = prices.find((p) => p.pick === input.pick)
  if (!price) return { ok: false, code: 'UNKNOWN_PRICE' }
  if (price.itemPrice) return { ok: false, code: 'ITEM_PRICE' }
  if (price.rate === input.rate) return { ok: false, code: 'SAME_PRICE' }
  if (price.mrp !== null && input.rate > price.mrp) return { ok: false, code: 'ABOVE_MRP', mrp: price.mrp }
  const under = await belowCostOf(db, ctx, input.productId, input.rate, price.pick, input.allowBelowCost === true)
  if (under) return under

  const nowIso = (input.now ?? new Date()).toISOString()
  await db.transaction(async (tx) => {
    await q(tx).update(schema.batches).set({ rate: input.rate, updatedAt: nowIso })
      .where(and(eq(schema.batches.productId, input.productId), inArray(schema.batches.id, price.batchIds)))
    await writeAudit(tx, ctx, {
      entity: 'batches', entityId: price.pick, action: 'update',
      before: { rate: price.rate }, after: { rate: input.rate },
    })
  })
  return { ok: true }
}

/** One move between prices, as the item page shows it under the table. */
export interface PriceMove {
  at: string
  by: string | null
  qty: Qty
  /** Null is the item's own price. */
  from: ShelfPrice | null
  to: ShelfPrice | null
}

/**
 * The latest moves between prices for an item, newest first. Read off the
 * movements themselves, which sync, so every till shows the same history.
 * The item's own side of a move has no movement (it is derived), so a move
 * with one side is from or to the item's own price.
 */
export async function priceMoves(db: SqlDriver, productId: string, limit = 10): Promise<PriceMove[]> {
  const rows = await q(db)
    .select({
      voucherId: schema.batchMovements.voucherId,
      qtyChange: schema.batchMovements.qtyChange,
      createdAt: schema.batchMovements.createdAt,
      by: schema.users.fullName,
      username: schema.users.username,
      mrp: schema.batches.mrp,
      rate: schema.batches.rate,
    })
    .from(schema.batchMovements)
    .innerJoin(schema.batches, eq(schema.batches.id, schema.batchMovements.batchId))
    .leftJoin(schema.users, eq(schema.users.id, schema.batchMovements.createdBy))
    .where(and(eq(schema.batchMovements.productId, productId), eq(schema.batchMovements.voucherType, 'price_move')))
    .orderBy(desc(schema.batchMovements.createdAt))
    .limit(limit * 2)
  const item = await itemPrice(db, productId)
  const moves = new Map<string, PriceMove>()
  for (const r of rows) {
    const price: ShelfPrice = { mrp: r.mrp ?? item.mrp, rate: r.rate ?? item.rate }
    const move = moves.get(r.voucherId) ?? { at: r.createdAt, by: r.by ?? r.username, qty: qty(Math.abs(r.qtyChange)), from: null, to: null }
    if (r.qtyChange < 0) move.from = price
    else move.to = price
    moves.set(r.voucherId, move)
  }
  return [...moves.values()].slice(0, limit)
}

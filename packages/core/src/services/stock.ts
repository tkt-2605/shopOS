import { eq, and, ne, inArray, isNull, isNotNull, asc, desc, sql, count } from 'drizzle-orm'
import type { SqlDriver } from '../db/driver.js'
import { q, schema } from '../db/q.js'
import { newId, observeId } from '../ids.js'
import { deviceId } from '../device.js'
import { type Qty, qty, addQty, hasAtLeast, QTY_SCALE, QTY_ZERO } from '../quantity.js'
import type { Money } from '../money.js'
import { movingAverage, fifo, type LedgerMovement, type Valuation, type FifoResult } from '../domain/valuation.js'
import { afterMerge } from './sync/afterMerge.js'

/**
 * stock_ledger is the truth; product_stock is a cache kept in the same transaction
 * so the preflight is O(1). recomputeStock() rebuilds the cache from the ledger and
 * reports any drift — if that ever returns a non-empty list, something wrote stock
 * outside this module.
 */

export interface StockPosting {
  productId: string
  qtyChange: Qty
  unitCost?: Money | null
  voucherType: string
  voucherId: string
  postingDate: string
  userId?: string | null
}

export async function currentStock(db: SqlDriver, productId: string): Promise<Qty> {
  const [row] = await q(db)
    .select({ onHand: schema.productStock.qtyOnHand })
    .from(schema.productStock)
    .where(eq(schema.productStock.productId, productId))
  return row?.onHand ?? QTY_ZERO
}

export async function postMovement(tx: SqlDriver, posting: StockPosting): Promise<Qty> {
  if (posting.qtyChange === 0) throw new RangeError('stock movement of zero')

  const held = await holding(tx, posting.productId)
  const after = addQty(held.qty, posting.qtyChange)

  // Goods leaving are valued at what the goods on the shelf cost, unless the
  // caller already knows (a reversal puts back exactly what it took out). With
  // nothing on the shelf there is no average to read, so the last rate the item
  // was known at stands in — see `movingAverage`, which defines the rule this
  // follows. A sale with no cost at all reports as pure profit.
  const unitCost = posting.unitCost
    ?? (posting.qtyChange < 0
      ? unitValueOf(held) ?? await lastKnownCost(tx, posting.productId)
      : null)

  // An inflow with no cost is valued at the last cost the ledger holds, as the
  // replay values it. Only asked for when it is needed.
  const inflowRate = posting.qtyChange > 0
    ? unitCost ?? await latestLedgerCost(tx, posting.productId)
    : null
  const afterValue = valueAfter(held, posting.qtyChange, inflowRate, after)

  const now = new Date().toISOString()

  await q(tx).insert(schema.stockLedger).values({
    id: await nextMovementId(tx, posting.productId),
    productId: posting.productId,
    postingDate: posting.postingDate,
    qtyChange: posting.qtyChange,
    unitCost,
    balanceQty: after,
    voucherType: posting.voucherType,
    voucherId: posting.voucherId,
    createdBy: posting.userId ?? null,
    createdAt: now,
    /* What the movement was worth: what the stock's value moved by, which is
       the value that actually came or went -- not the rate times the quantity
       rounded, which the floor at zero and uneven rates make it not quite.
       Null when the movement had no rate at all: unknown, and not zero. */
    valueChange: unitCost === null && inflowRate === null ? null : (afterValue - held.value) as Money,
    // Whose shelf `balanceQty` is: this till's, and no other's (060).
    deviceId: deviceId(),
  })

  await cacheStock(tx, posting.productId, after, afterValue, now)

  return after
}

/**
 * The cache, written as one statement.
 *
 * Upsert rather than read-then-write: two tills posting movements for the same
 * product would otherwise both find no row and both insert one.
 */
async function cacheStock(
  db: SqlDriver,
  productId: string,
  onHand: Qty,
  value: number,
  now: string,
): Promise<void> {
  await q(db).insert(schema.productStock)
    .values({ productId, qtyOnHand: onHand, stockValue: value as Money, updatedAt: now })
    .onConflictDoUpdate({
      target: schema.productStock.productId,
      set: {
        qtyOnHand: sql`excluded.qty_on_hand`,
        stockValue: sql`excluded.stock_value`,
        updatedAt: sql`excluded.updated_at`,
      },
    })
}

interface Holding {
  qty: Qty
  value: number
}

async function holding(tx: SqlDriver, productId: string): Promise<Holding> {
  const [row] = await q(tx)
    .select({ onHand: schema.productStock.qtyOnHand, value: schema.productStock.stockValue })
    .from(schema.productStock)
    .where(eq(schema.productStock.productId, productId))
  return { qty: row?.onHand ?? QTY_ZERO, value: row?.value ?? 0 }
}

/** Moving average: what one base unit on the shelf is worth right now. */
function unitValueOf(held: Holding): Money | null {
  if (held.qty <= 0 || held.value <= 0) return null
  return Math.round((held.value * QTY_SCALE) / held.qty) as Money
}

function valueOf(unitCost: Money, quantity: Qty): number {
  return Math.round((unitCost * quantity) / QTY_SCALE)
}

/**
 * What the holding is worth after a movement. The live half of the rule written
 * out on `movingAverage`, and written the same way, expression for expression:
 * the replay is the drift detector, so any difference in rounding is drift.
 *
 * Goods leaving take their share of the *value*, not a rounded rate times the
 * quantity. Rounding the rate first and multiplying was a paisa off the replay
 * on an ordinary sale -- one at 100 and two at 101, sell two -- so the detector
 * reported drift on items nothing had gone wrong with.
 */
function valueAfter(held: Holding, change: Qty, inflowRate: Money | null, after: Qty): number {
  if (after <= 0) return 0

  if (change > 0) {
    const rate = inflowRate ?? 0
    // Coming back from a shortfall: the goods that were owed were never paid for,
    // so only what is left over carries value, at the rate it arrived at.
    if (held.qty < 0) return Math.max(0, valueOf(rate as Money, after))
    return Math.max(0, held.value + valueOf(rate as Money, change))
  }

  // Only the part that was actually on the shelf carries value out with it.
  const covered = Math.max(0, Math.min(-change, held.qty))
  const value = covered > 0 && held.qty > 0
    ? held.value - Math.round((held.value / held.qty) * covered)
    : held.value
  return Math.max(0, value)
}

/** The last cost any movement of this item carried, in the order they were made. */
async function latestLedgerCost(tx: SqlDriver, productId: string): Promise<Money | null> {
  const [row] = await q(tx)
    .select({ unitCost: schema.stockLedger.unitCost })
    .from(schema.stockLedger)
    .where(and(eq(schema.stockLedger.productId, productId), isNotNull(schema.stockLedger.unitCost)))
    .orderBy(desc(MADE))
    .limit(1)
  return row?.unitCost ?? null
}

/**
 * The most recent rate this item was known at. Goods bought in are preferred
 * over goods issued, because a purchase is a price somebody actually paid.
 */
async function lastKnownCost(tx: SqlDriver, productId: string): Promise<Money | null> {
  const [row] = await q(tx)
    .select({ unitCost: schema.stockLedger.unitCost })
    .from(schema.stockLedger)
    .where(and(
      eq(schema.stockLedger.productId, productId),
      isNotNull(schema.stockLedger.unitCost),
    ))
    /* Purchases before issues, then the most recent of whichever won. The
       first term is a boolean sorted descending, so every row where goods came
       *in* sorts ahead of every row where they went out. */
    .orderBy(desc(sql`${schema.stockLedger.qtyChange} > 0`), desc(MADE))
    .limit(1)
  return row?.unitCost ?? null
}

/**
 * An id that sorts after every movement of this product already held.
 *
 * The ledger is replayed in id order, and the cache was built in the order
 * movements were posted here, so the two agree only if a new movement's id is
 * the greatest for its product. `newId` keeps that true of ids this process
 * mints, but not of rows that arrived from a till whose clock runs ahead --
 * their ids are in this till's future, and a sale posted now would otherwise
 * sort before them on replay and show as drift on a product nothing went wrong
 * with. So the id clock is moved past the product's highest id first: a hybrid
 * logical clock, read from the one index that already holds the answer.
 */
async function nextMovementId(tx: SqlDriver, productId: string): Promise<string> {
  const [top] = await q(tx)
    .select({ id: schema.stockLedger.id })
    .from(schema.stockLedger)
    .where(eq(schema.stockLedger.productId, productId))
    .orderBy(desc(MADE))
    .limit(1)
  if (top) observeId(top.id)
  return newId()
}

/**
 * The order movements were made in, as every till holding them agrees on it.
 *
 * This used to be `rowid`, which is only *this* database's order: a movement
 * made on another till gets its rowid when it arrives here. Two tills holding
 * identical ledgers replayed them in different orders, and moving-average
 * valuation depends on order, so they computed different stock values and the
 * post-merge repair locked each into its own. The id is a UUIDv7 that `newId`
 * keeps strictly increasing on the till that mints it, so it is the order the
 * rows were made in there and the same order everywhere else. `posting_date`
 * is a different question -- a backdated entry belongs where it was entered,
 * not where its date puts it.
 */
const MADE = schema.stockLedger.id

/**
 * What the goods on hand are worth, and what one unit of them costs. Reported
 * rather than stored as a rate, because the rate is the lossy half of the pair.
 */
export async function stockValue(
  db: SqlDriver,
  productId: string,
): Promise<{ qty: Qty; value: Money; unitCost: Money | null }> {
  const held = await holding(db, productId)
  return { qty: held.qty, value: held.value as Money, unitCost: unitValueOf(held) }
}

/**
 * What a product cost when it left on a given voucher. Goods coming back from a
 * sale return at the cost they went out at — valuing them at today's average
 * instead would move money between periods every time a customer changed their mind.
 */
export async function issuedUnitCost(
  tx: SqlDriver,
  voucherType: string,
  voucherId: string,
  productId: string,
): Promise<Money | null> {
  const [row] = await q(tx)
    .select({ unitCost: schema.stockLedger.unitCost })
    .from(schema.stockLedger)
    .where(and(
      eq(schema.stockLedger.voucherType, voucherType),
      eq(schema.stockLedger.voucherId, voucherId),
      eq(schema.stockLedger.productId, productId),
      isNotNull(schema.stockLedger.unitCost),
    ))
    .orderBy(asc(MADE))
    .limit(1)
  return row?.unitCost ?? null
}

export interface StockRequirement {
  productId: string
  productName: string
  required: Qty
}

export interface StockShortfall {
  productId: string
  productName: string
  required: Qty
  available: Qty
}

/**
 * Checks every line before anything is written. Integer quantities make this exact —
 * the float version of this comparison rejected sales of fractional-kg items the
 * shop actually had.
 */
export async function checkAvailability(
  db: SqlDriver,
  requirements: StockRequirement[],
): Promise<StockShortfall[]> {
  const shortfalls: StockShortfall[] = []

  /* Summed per item first. One item on two lines of a bill -- two of a pen,
     then two more -- was checked line by line against the same shelf, and each
     line of two passed against three, so a shop that refuses to sell what it
     does not have sold four. */
  const byItem = new Map<string, StockRequirement>()
  for (const req of requirements) {
    const seen = byItem.get(req.productId)
    byItem.set(req.productId, seen ? { ...seen, required: (seen.required + req.required) as Qty } : req)
  }

  for (const req of byItem.values()) {
    const [tracked] = await q(db)
      .select({ isStockTracked: schema.products.isStockTracked })
      .from(schema.products)
      .where(eq(schema.products.id, req.productId))
    if (!tracked || tracked.isStockTracked === 0) continue

    const available = await currentStock(db, req.productId)
    if (!hasAtLeast(available, req.required)) {
      shortfalls.push({ productId: req.productId, productName: req.productName, required: req.required, available })
    }
  }

  return shortfalls
}

export interface StockDrift {
  productId: string
  cached: Qty
  actual: Qty
  cachedValue: Money
  actualValue: Money
}

export interface RecomputeOptions {
  /** Write the replayed figure back over the cache, rather than only reporting. */
  repair?: boolean
  /**
   * Replay only these products. Omitted means every product in the shop.
   *
   * An empty array is "nothing to replay" and returns at once — it is what a
   * caller naturally passes when nothing was touched, and treating it as "all"
   * would be a trap.
   */
  productIds?: readonly string[]
}

/**
 * How many product ids to put in one `IN (...)`.
 *
 * SQLite's parameter ceiling is 32,766 on anything current, so this is not
 * about the limit; it is about the query plan. A very long `IN` list stops
 * being a series of index seeks, and a merge that touched four hundred products
 * is better served by three queries than by one enormous one.
 */
const CHUNK = 200

/**
 * Checks the stock cache against the ledger, and optionally repairs it.
 *
 * ## Scoped, since Phase 3
 *
 * This replays the ledger, and the ledger is the longest table in the shop. On
 * a year of trade — 47,000 movements — a full replay is about 160 ms, and it
 * was being run on every Dashboard mount and after every sync round that
 * carried a single stock row. Both of those are the wrong shape: opening a
 * screen should not cost a linear pass over the shop's history, and a merge
 * that moved one product should not re-derive four hundred.
 *
 * With `productIds` it replays only those, which is the same arithmetic on a
 * hundredth of the rows. Without them it replays everything, which is still
 * exactly what a periodic drift check wants — the unbounded version is the one
 * that finds a product nobody has touched, and it stays on the weekly job.
 */
export async function recomputeStock(db: SqlDriver, opts: RecomputeOptions = {}): Promise<StockDrift[]> {
  const scope = opts.productIds
  if (scope && scope.length === 0) return []

  const drift: StockDrift[] = []
  const now = new Date().toISOString()

  for (const ids of scope ? chunked(scope, CHUNK) : [null]) {
    drift.push(...await replay(db, ids, opts.repair === true, now))
  }

  return drift
}

/** One pass: `ids` null means the whole shop. */
async function replay(
  db: SqlDriver,
  ids: readonly string[] | null,
  repair: boolean,
  now: string,
): Promise<StockDrift[]> {
  /* Replayed rather than summed.

     The cache used to be checked against SUM(qty_change * unit_cost), which is
     only the same answer while stock never goes below zero. Once a shop can
     sell against a wrong count, the running value floors at zero and a later
     delivery rebases it, and neither of those survives being added up — the
     check would report drift on every overdrawn item for ever. So the ledger is
     replayed through the one function that defines the rule.

     `ORDER BY product_id, id` and not by `posting_date`: the rule depends on
     the order the movements were *made*, because that is the order the cache
     was built in. A backdated stock entry belongs where it was entered, not
     where its date would put it, and sorting by date would make this function
     disagree with `postMovement` about a shop that has ever backdated one. */
  const ledger = await q(db)
    .select({
      productId: schema.stockLedger.productId,
      qtyChange: schema.stockLedger.qtyChange,
      unitCost: schema.stockLedger.unitCost,
    })
    .from(schema.stockLedger)
    .where(ids ? inArray(schema.stockLedger.productId, [...ids]) : undefined)
    .orderBy(asc(schema.stockLedger.productId), asc(MADE))

  const byProduct = new Map<string, LedgerMovement[]>()
  for (const row of ledger) {
    const movements = byProduct.get(row.productId) ?? []
    movements.push({ qtyChange: row.qtyChange, unitCost: row.unitCost })
    byProduct.set(row.productId, movements)
  }

  /* Driven from `products` rather than from the ledger, so a product whose
     cache says something and whose ledger says nothing is still caught. That is
     the drift worth finding: a row written by something outside this module. */
  const cache = await q(db)
    .select({
      productId: schema.products.id,
      cached: schema.productStock.qtyOnHand,
      cachedValue: schema.productStock.stockValue,
    })
    .from(schema.products)
    .leftJoin(schema.productStock, eq(schema.productStock.productId, schema.products.id))
    .where(ids ? inArray(schema.products.id, [...ids]) : undefined)

  const drift: StockDrift[] = []

  for (const row of cache) {
    const truth = movingAverage(byProduct.get(row.productId) ?? [])
    const cached = row.cached ?? QTY_ZERO
    const cachedValue = row.cachedValue ?? 0
    if (cached === truth.qtyOnHand && cachedValue === truth.totalValue) continue

    drift.push({
      productId: row.productId,
      cached,
      actual: truth.qtyOnHand,
      cachedValue: cachedValue as Money,
      actualValue: truth.totalValue,
    })

    if (repair) await cacheStock(db, row.productId, truth.qtyOnHand, truth.totalValue, now)
  }

  return drift
}

function chunked<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

export async function reverseVoucher(
  tx: SqlDriver,
  voucherType: string,
  voucherId: string,
  postingDate: string,
  userId?: string | null,
): Promise<void> {
  const movements = await q(tx)
    .select({
      productId: schema.stockLedger.productId,
      qtyChange: schema.stockLedger.qtyChange,
      unitCost: schema.stockLedger.unitCost,
    })
    .from(schema.stockLedger)
    .where(and(
      eq(schema.stockLedger.voucherType, voucherType),
      eq(schema.stockLedger.voucherId, voucherId),
      ne(schema.stockLedger.qtyChange, QTY_ZERO),
    ))
    .orderBy(asc(MADE))

  for (const m of movements) {
    await postMovement(tx, {
      productId: m.productId,
      qtyChange: qty(-m.qtyChange),
      unitCost: m.unitCost,
      voucherType: `${voucherType}_reversal`,
      voucherId,
      postingDate,
      userId: userId ?? null,
    })
  }
}

/** Replays a product's ledger so valuation reflects what was actually paid. */
export async function productValuation(db: SqlDriver, productId: string): Promise<Valuation>
export async function productValuation(db: SqlDriver, productId: string, method: 'moving_average'): Promise<Valuation>
export async function productValuation(db: SqlDriver, productId: string, method: 'fifo'): Promise<FifoResult>
export async function productValuation(
  db: SqlDriver,
  productId: string,
  method: 'moving_average' | 'fifo' = 'moving_average',
): Promise<Valuation | FifoResult> {
  const movements = await q(db)
    .select({
      qtyChange: schema.stockLedger.qtyChange,
      unitCost: schema.stockLedger.unitCost,
    })
    .from(schema.stockLedger)
    .where(eq(schema.stockLedger.productId, productId))
    .orderBy(asc(MADE))

  return method === 'fifo' ? fifo(movements) : movingAverage(movements)
}

/**
 * Whether an item is a family's name: it has variants in use (`variants.ts`).
 *
 * Such an item holds no stock of its own going forward -- the stock is on the
 * variants -- so nothing sells it or buys it in. A bill and a stock entry
 * coming in each ask this. Kept out of
 * `variants.ts`, which posts stock entries, so the stock entry service can
 * ask it without a cycle: here, beside the rest of what a shelf may hold.
 */
export async function isFamilyName(db: SqlDriver, productId: string): Promise<boolean> {
  const [family] = await q(db)
    .select({ n: count() })
    .from(schema.products)
    .where(and(eq(schema.products.parentProductId, productId), isNull(schema.products.deletedAt), eq(schema.products.isActive, 1)))
  return (family?.n ?? 0) > 0
}

/* After a merge: the stock on hand of every product whose movements arrived.
   Only those, and after the merge rather than inside it, so a busy counter is
   not held behind a long transaction; a recompute that is missed is picked up
   by the next sync or the weekly replay. A deleted movement is refused by the
   database since 052 and changes nothing; a movement with no product to read
   answers "cannot tell" and the whole ledger is replayed, which is slow and
   correct. This used to replay every product on every merge (before Phase 3),
   and before that nothing did, which is how two tills each selling the last one
   never showed below zero. */
afterMerge({
  name: 'stock on hand', order: 20,
  scope: (arrived) => {
    const ids = new Set<string>()
    for (const record of arrived) {
      if (record.table !== 'stock_ledger' || record.op === 'delete') continue
      const id = record.row?.['product_id']
      if (typeof id !== 'string') return null
      ids.add(id)
    }
    return [...ids]
  },
  repair: async (db, productIds) => { await recomputeStock(db, { repair: true, ...(productIds ? { productIds } : {}) }); return 0 },
})

import type { SqlDriver } from '../../db/driver.js'
import { type Qty, negQty } from '../../quantity.js'
import { checkAvailability, postMovement, type StockShortfall } from '../stock.js'
import { issueForSale, priceSplitsOf, type SaleLine } from '../batchSale.js'
import type { PriceSplit } from '../../domain/batches.js'

/*
 * What a bill does to the shelf: which lines it cannot cover, and taking the
 * goods off -- out of the ledger, and out of their batches where they have any.
 */

export interface BillStockLine {
  id: string
  idx: number
  productId: string
  productName: string
  baseQty: Qty
  /** The batch the line was priced from (070), sold out of first. */
  batchId?: string | null
}

/** The bill's lines as the batches see them: each with the batch it was priced from. */
function saleLinesOf(
  lines: readonly BillStockLine[],
  batchPicks: Readonly<Record<number, string>> | undefined,
): SaleLine[] {
  return lines.map((l) => ({
    lineId: l.id, productId: l.productId, qty: l.baseQty, pick: batchPicks?.[l.idx] ?? l.batchId ?? null,
  }))
}

/** A line that wants more than its own price holds while another price has stock. */
export interface BillPriceSplit extends PriceSplit {
  idx: number
  productName: string
  wanted: Qty
}

/** The lines that must be split by price before the bill can go. See `allocateAtPrice`. */
export async function priceSplitsFor(
  db: SqlDriver,
  lines: readonly BillStockLine[],
  batchPicks: Readonly<Record<number, string>> | undefined,
  today: string,
): Promise<BillPriceSplit[]> {
  const splits = await priceSplitsOf(db, saleLinesOf(lines, batchPicks), today)
  return lines.flatMap((l) => {
    const split = splits.get(l.id)
    return split ? [{ idx: l.idx, productName: l.productName, wanted: l.baseQty, ...split }] : []
  })
}

/** The lines the shelf cannot cover. Asked before the money is taken. */
export function shortfallsOf(db: SqlDriver, lines: readonly BillStockLine[]): Promise<StockShortfall[]> {
  return checkAvailability(db, lines.map((l) => ({
    productId: l.productId, productName: l.productName, required: l.baseQty,
  })))
}

/**
 * Takes a submitted bill's goods off the shelf.
 *
 * Batches first, because stock no batch accounts for is read off the shelf as
 * it stands before the ledger moves. See `issueForSale`.
 */
export async function takeOffShelf(
  tx: SqlDriver,
  input: {
    billId: string
    postingDate: string
    actorId: string
    lines: readonly BillStockLine[]
    batchPicks?: Readonly<Record<number, string>> | undefined
  },
): Promise<void> {
  await issueForSale(tx, {
    voucherType: 'bill',
    voucherId: input.billId,
    postingDate: input.postingDate,
    userId: input.actorId,
    lines: saleLinesOf(input.lines, input.batchPicks),
  })

  for (const line of input.lines) {
    await postMovement(tx, {
      productId: line.productId,
      qtyChange: negQty(line.baseQty),
      voucherType: 'bill',
      voucherId: input.billId,
      postingDate: input.postingDate,
      userId: input.actorId,
    })
  }
}

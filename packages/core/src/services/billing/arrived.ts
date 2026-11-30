/*
 * A bill's own records -- its stock movements, its entries in the books --
 * travel apart from it and can arrive out of step with it, before or after.
 * What a counter has to know about that before and after it cancels a bill.
 */
import type { SqlDriver } from '../../db/driver.js'
import { normalise } from '../../domain/ledger.js'
import { build } from '../ledger/vouchers.js'
import { reconcileDoubleReversals } from '../stockReversals.js'
import { recomputeStock } from '../stock.js'

/**
 * Whether all of an issued bill has reached this till: its stock movements and
 * its entries in the books, and not only the bill.
 *
 * They travel as records of their own, in batches, so a till can hold a bill
 * whose cost-of-goods lines have not come yet. Cancelling it there -- by itself
 * or by a correction -- reverses what is here: its books' reversal, whose ids
 * are the bill's and alike on every till, came out short of the lines still on
 * their way, differed from another till's reversal of the same bill, and was
 * refused by the main as an edit of an append-only row (sim.syncEdits, random
 * days, seed 252354). So a bill is cancelled only once it is all here; until
 * then the counter is told to sync first.
 *
 * All here means: one stock movement for each line (`takeOffShelf` writes one
 * per line), and the entries in the books exactly the ones the bill builds to
 * now (`ledger/vouchers.ts`). A bill with no entries at all is from before the
 * books and is posted when it is cancelled, so it counts as here.
 */
export async function arrivedWhole(db: SqlDriver, billId: string): Promise<boolean> {
  // raw: two counts over the bill's own rows.
  const counts = await db.get<{ lines: number; moves: number }>(
    `SELECT (SELECT count(*) FROM bill_items WHERE bill_id = ?) AS lines,
            (SELECT count(*) FROM stock_ledger WHERE voucher_type = 'bill' AND voucher_id = ?) AS moves`,
    [billId, billId],
  )
  if (!counts || counts.moves < counts.lines) return false

  const held = await db.query<{ account: string; debit: number; credit: number; party_id: string | null }>(
    `SELECT account, debit, credit, party_id FROM gl_entries
      WHERE voucher_type = 'bill' AND voucher_id = ? AND is_reversal = 0`,
    [billId],
  )
  if (held.length === 0) return true
  const built = await build(db, 'bill', billId)
  if (!built) return false

  const key = (l: { account: string; debit: number; credit: number; party: string | null }) =>
    `${l.account}|${l.debit}|${l.credit}|${l.party ?? ''}`
  const want = normalise(built.lines).map((l) => key({ ...l, party: l.party?.id ?? null })).sort()
  const have = held.map((l) => key({ ...l, party: l.party_id })).sort()
  return want.length === have.length && want.every((k, i) => k === have[i])
}

/**
 * After a bill is cancelled here -- by itself or by a correction -- the stock
 * it put back, taken back again if another till had already put it back.
 *
 * Another till's cancelling can send its stock reversal ahead of the
 * cancelling itself (they are separate records in the feed), so this till may
 * cancel a bill whose goods are already back on its shelf. Every till answers
 * the second set of reversals with a movement derived from it
 * (`stockReversals.ts`), but only after a merge brings in stock rows for the
 * bill -- and none come for one this till already had. So it is done here, once
 * the cancelling has committed, the way a merge does it.
 */
export async function takeBackSecondReversal(db: SqlDriver, billId: string): Promise<void> {
  const found = await reconcileDoubleReversals(db, { repair: true, voucherIds: [billId] })
  if (found.length === 0) return
  await recomputeStock(db, { repair: true, productIds: [...new Set(found.map((f) => f.productId))] })
}

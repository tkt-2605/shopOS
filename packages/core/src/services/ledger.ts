import { MERGE_BUDGET_MS, type SqlDriver } from '../db/driver.js'
import { q, schema } from '../db/q.js'
import { UnbalancedPostingError } from '../domain/ledger.js'
import { postGl, reverseGl } from './ledger/post.js'
import { build, reversalStockVoucher, stockValueOf, type VoucherType } from './ledger/vouchers.js'
import { voucherKinds } from './ledger/kinds.js'

/*
 * The general ledger, as the services see it: post a document, reverse one,
 * and fill in whatever is missing.
 *
 * In pieces: `domain/ledger.ts` is the chart and the rule that every posting
 * balances, `ledger/vouchers.ts` what each kind of document posts, and
 * `ledger/post.ts` the writing. A service calls one of the two functions below
 * inside its own transaction, after the document's own rows are written, and
 * that is the whole of its knowledge of the books.
 */

export type { VoucherType } from './ledger/vouchers.js'

/** Posts a submitted document's entries. Nothing for a document that posts none. */
export async function postVoucherGl(tx: SqlDriver, type: VoucherType, id: string): Promise<void> {
  const built = await build(tx, type, id)
  if (built) await postGl(tx, built.voucher, built.lines)
}

/**
 * Reverses a cancelled document's entries, posting the originals first if
 * they were never posted -- a document cancelled on a till that predates the
 * ledger arrives here with neither.
 */
export async function reverseVoucherGl(tx: SqlDriver, type: VoucherType, id: string): Promise<void> {
  const built = await build(tx, type, id)
  if (!built) return
  await postGl(tx, built.voucher, built.lines)
  const stock = reversalStockVoucher(type)
  await reverseGl(tx, built.voucher, stock === null ? null : await stockValueOf(tx, stock, id))
}

/** A document that should have entries: submitted, or cancelled (which needs its reversal too). */
async function findMissing(db: SqlDriver): Promise<{ type: VoucherType; id: string; docstatus: number }[]> {
  const found: { type: VoucherType; id: string; docstatus: number; at: string }[] = []
  // Each kind of document says how its own missing ones are found (`ledger/kinds.ts`).
  for (const select of voucherKinds().map((k) => k.missing)) {
    found.push(...await db.query<{ type: VoucherType; id: string; docstatus: number; at: string }>(select))
  }
  return found.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
}

/**
 * Documents that should have entries in the books and have none, as
 * `type:id`. Read only: once the history is filled in (`fillLedgerOnce`), every
 * one of these is a document whose own figures did not add up, left for a
 * person rather than guessed at.
 */
export async function documentsWithoutEntries(db: SqlDriver): Promise<string[]> {
  return (await findMissing(db)).map((m) => `${m.type}:${m.id}`)
}

/**
 * How many vouchers go into one transaction, so a long backfill does not hold
 * the counter. Each voucher is a dozen or so round trips to the Rust side, and
 * the till's watchdog rolls back a transaction left open past its budget -- at
 * 200 a batch the first open of a busy shop on a slow machine could run past
 * it, and then the app would fail to open, every time. Fifty a batch, and each
 * batch given the budget a merge gets.
 */
const BATCH = 50

export interface MissingGlOutcome {
  /** Documents whose entries were written now. */
  posted: number
  /**
   * Documents whose own figures do not add up, so no entries could be made for
   * them: `type:id`. Left for a person, never guessed at. A document a till
   * submits itself can never be here -- it would have been refused at submit.
   */
  unbalanced: string[]
}

/**
 * Posts every document that should have entries and has none.
 *
 * Idempotent, and safe on two tills at once: the entries' ids come from the
 * document, so two tills posting the same one write the same rows. Right only
 * while this database holds the whole of each document it finds -- its stock
 * movements as well as its lines -- which is why it no longer runs after a
 * merge or on every opening. See `fillLedgerOnce`.
 */
export async function postMissingGl(db: SqlDriver): Promise<MissingGlOutcome> {
  const missing = await findMissing(db)
  const unbalanced: string[] = []
  for (let i = 0; i < missing.length; i += BATCH) {
    const slice = missing.slice(i, i + BATCH)
    await db.transaction(async (tx) => {
      for (const v of slice) {
        /* One document that does not add up must not stop the rest, and must
           not stop a sync: it is reported and skipped. Nothing of it is
           written -- a posting is checked before a row of it goes in. */
        try {
          if (v.docstatus === 2) await reverseVoucherGl(tx, v.type, v.id)
          else await postVoucherGl(tx, v.type, v.id)
        } catch (err) {
          if (!(err instanceof UnbalancedPostingError)) throw err
          unbalanced.push(`${v.type}:${v.id}`)
        }
      }
    }, { budgetMs: MERGE_BUDGET_MS })
  }
  return { posted: missing.length - unbalanced.length, unbalanced }
}

/**
 * Fills in the books for this database's history, once (066).
 *
 * The documents that need it are the ones held here before this database had
 * a ledger. Every till able to sync now posts with each document, and a
 * document from another till arrives with its entries behind it. Filling in
 * again later -- after a merge, or on an opening halfway through a till
 * joining a shop -- finds documents whose stock movements and entries are
 * still on the way, posts them without their cost, and the entries the other
 * till posted are then refused under the same ids (`syncLedger.test.ts`).
 *
 * Null when it had already been done.
 */
export async function fillLedgerOnce(db: SqlDriver): Promise<MissingGlOutcome | null> {
  const [state] = await q(db).select({ filled: schema.syncState.ledgerFilled }).from(schema.syncState)
  if (state?.filled === 1) return null
  const outcome = await postMissingGl(db)
  await q(db).update(schema.syncState).set({ ledgerFilled: 1 })
  return outcome
}

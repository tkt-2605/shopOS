import { eq, and, sql } from 'drizzle-orm'
import type { SqlDriver } from '../../db/driver.js'
import { q, schema } from '../../db/q.js'
import { businessDate } from '../../dates.js'
import { DRAFT, SUBMITTED, CANCELLED } from '../../integrity/docstatus.js'
import { closedFor } from '../books.js'
import type { AmendBillRefusal } from './types.js'
import { arrivedWhole } from './arrived.js'
import { WRITTEN_OFF } from '../../domain/credit.js'

/*
 * What stops a bill being edited (`amend.ts`, `correct.ts`), asked before
 * anything is written.
 */

/**
 * Why a bill cannot be corrected, or null. Asked when the draft is made and
 * again when it is paid, since a return or another correction can arrive by
 * sync in between.
 *
 * `draftId` is the correction being paid, which is not a rival to itself.
 */
export async function refusedCorrection(
  db: SqlDriver,
  source: { id: string; docstatus: number; postingDate: string },
  draftId?: string,
): Promise<AmendBillRefusal | null> {
  /* The whole chain, not only this bill's own corrections. A corrected to B
     and B to C leaves A and B cancelled and C standing; a check of A's
     direct corrections alone found B cancelled and let A be corrected again,
     which stood a second bill beside C for the same sale. */
  const chain = await correctionChain(db, source.id)
  const rivals = chain.filter((r) => r.id !== source.id && r.id !== draftId && r.docstatus !== CANCELLED)
  const issued = rivals.find((r) => r.docstatus === SUBMITTED)
  if (issued) return { ok: false, code: 'ALREADY_CORRECTED', docNo: issued.docNo }
  if (rivals.some((r) => r.docstatus === DRAFT)) return { ok: false, code: 'BEING_CORRECTED' }

  /* Only a bill still standing has these to answer for: one already
     cancelled has given its stock and its money back. */
  if (source.docstatus !== SUBMITTED) return null
  if (!await arrivedWhole(db, source.id)) return { ok: false, code: 'NOT_ARRIVED' }

  /* The return is against the original's lines. A correction does not have
     those lines, so the goods taken back would belong to nothing; the return
     is cancelled first, or the return itself is the correction. */
  const [returns] = await q(db)
    .select({ n: sql<number>`count(*)` })
    .from(schema.salesReturns)
    .where(and(eq(schema.salesReturns.billId, source.id), eq(schema.salesReturns.docstatus, SUBMITTED)))
  if ((returns?.n ?? 0) > 0) return { ok: false, code: 'HAS_RETURNS', returnCount: returns!.n }

  /* A write-off is a debt forgiven, not money: it cannot follow the bill to a
     correction made out to somebody else, paid at the counter, or for less,
     and freed it would read as money the shop holds and could hand back in
     cash. The write-off is cancelled first, on the customer's account. */
  const [writtenOff] = await q(db)
    .select({ n: sql<number>`count(*)` })
    .from(schema.paymentAllocations)
    .innerJoin(schema.paymentEntries, and(
      eq(schema.paymentEntries.id, schema.paymentAllocations.paymentId),
      eq(schema.paymentEntries.docstatus, SUBMITTED),
      eq(schema.paymentEntries.method, 'adjustment'),
      eq(schema.paymentEntries.reference, WRITTEN_OFF),
    ))
    .where(eq(schema.paymentAllocations.billId, source.id))
  if ((writtenOff?.n ?? 0) > 0) return { ok: false, code: 'HAS_WRITE_OFF' }

  return closedFor(db, source.postingDate)
}

/**
 * Why a correction's date will not do, or null: after today, or inside a
 * closed period. Asked on every save of the draft and again when it is paid.
 */
export async function refusedCorrectionDate(
  db: SqlDriver,
  postingDate: string,
  now: Date,
): Promise<Extract<AmendBillRefusal, { code: 'DATE_IN_FUTURE' | 'PERIOD_CLOSED' }> | null> {
  if (postingDate > businessDate(now)) return { ok: false, code: 'DATE_IN_FUTURE' }
  return closedFor(db, postingDate)
}

/**
 * Every bill in the chain of corrections this one belongs to: up to the bill
 * the chain started from, then everything corrected from it, at any depth.
 *
 * raw: two recursive CTEs, which the query builder has no shape for.
 */
export async function correctionChain(
  db: SqlDriver,
  billId: string,
): Promise<{ id: string; docNo: string; docstatus: number }[]> {
  return db.query<{ id: string; docNo: string; docstatus: number }>(
    `WITH RECURSIVE up(id, parent) AS (
       SELECT id, amended_from FROM bills WHERE id = ?
       UNION ALL
       SELECT b.id, b.amended_from FROM bills b JOIN up ON b.id = up.parent
     ),
     down(id) AS (
       SELECT id FROM up WHERE parent IS NULL
       UNION ALL
       SELECT b.id FROM bills b JOIN down ON b.amended_from = down.id
     )
     SELECT b.id, b.doc_no AS docNo, b.docstatus FROM bills b JOIN down ON down.id = b.id`,
    [billId],
  )
}

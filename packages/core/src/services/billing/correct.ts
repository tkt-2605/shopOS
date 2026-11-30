import { eq, and, sql } from 'drizzle-orm'
import type { SqlDriver } from '../../db/driver.js'
import { q, schema } from '../../db/q.js'
import { businessDate } from '../../dates.js'
import { refusedCorrection, refusedCorrectionDate } from './correctGuards.js'
import { type Money, ZERO } from '../../money.js'
import { SUBMITTED } from '../../integrity/docstatus.js'
import { requirePermission } from '../../integrity/permissions.js'
import { newId } from '../../ids.js'
import { writeAudit } from '../../integrity/audit.js'
import { cancelBillIn } from './cancel.js'
import type { SubmitBillResult } from './types.js'

export { carrySpentPoints } from './carryPoints.js'
export { takeBackSecondReversal } from './arrived.js'

/*
 * A bill edited: the corrected copy replaces the original in one transaction.
 *
 * The draft carries `amended_from` from the moment it is made (`amendBill`),
 * and the original stays issued all the while it is being worked on. Paying
 * the draft is what replaces it: `submitBill` asks `replaceOriginal` first, so
 * the original's stock is back on the shelf and its credit off the account
 * before the correction is checked against either, and if anything after that
 * refuses the correction, the transaction is undone and the original stands.
 */

/**
 * The date a bill is issued on: a correction's own, any other the day it is
 * paid (Rule 46(b): an invoice is dated the day it is issued). With the
 * moment its number's fiscal year is read from.
 */
export function issueDate(bill: { amendedFrom: string | null; postingDate: string }, now: Date): { postingDate: string; numberedOn: Date } {
  if (!bill.amendedFrom) return { postingDate: businessDate(now), numberedOn: now }
  return { postingDate: bill.postingDate, numberedOn: new Date(`${bill.postingDate}T12:00:00`) }
}

export interface Replaced {
  /** The bill the correction replaces; null when it was cancelled already. */
  source: { id: string; docNo: string; customerId: string | null } | null
}

type Refusal = Extract<SubmitBillResult, { ok: false }>

/**
 * Inside `submitBill`'s transaction, before anything else is asked of the
 * correction: refuses it, or cancels the original. Credit taken against the
 * original is freed by the cancelling (an allocation to a cancelled bill is no
 * longer spent; `advanceCredit`), and `settleFromOriginal` sets it against the
 * correction once that is issued.
 */
export async function replaceOriginal(
  tx: SqlDriver,
  draft: { id: string; amendedFrom: string; postingDate: string; registerId: string },
  actorId: string,
  now: Date,
): Promise<Refusal | Replaced> {
  await requirePermission(tx, actorId, 'bill', 'amend')
  const dated = await refusedCorrectionDate(tx, draft.postingDate, now)
  if (dated) return dated

  const [source] = await q(tx)
    .select({
      id: schema.bills.id,
      docNo: schema.bills.docNo,
      docstatus: schema.bills.docstatus,
      postingDate: schema.bills.postingDate,
      registerId: schema.bills.registerId,
      customerId: schema.bills.customerId,
    })
    .from(schema.bills)
    .where(eq(schema.bills.id, draft.amendedFrom))
  if (!source) return { source: null }

  const refused = await refusedCorrection(tx, source, draft.id)
  if (refused) return refused as Refusal
  if (source.docstatus !== SUBMITTED) return { source: null }

  await cancelBillIn(tx, {
    bill: source,
    reason: 'Corrected',
    drawerRegisterId: draft.registerId,
    actorId,
    now,
  })
  return { source: { id: source.id, docNo: source.docNo, customerId: source.customerId } }
}

/**
 * What was paid on the original by receipts that still stand, receipt by
 * receipt, oldest first. After the original is cancelled these are what its
 * cancelling freed, and the only money a correction takes back.
 */
async function paidOnOriginal(tx: SqlDriver, billId: string): Promise<{ paymentId: string; amount: Money }[]> {
  return q(tx)
    .select({ paymentId: schema.paymentAllocations.paymentId, amount: schema.paymentAllocations.amount })
    .from(schema.paymentAllocations)
    .innerJoin(schema.paymentEntries, and(
      eq(schema.paymentEntries.id, schema.paymentAllocations.paymentId),
      eq(schema.paymentEntries.docstatus, SUBMITTED),
    ))
    .where(eq(schema.paymentAllocations.billId, billId))
    .orderBy(schema.paymentEntries.postingDate, schema.paymentEntries.docNo)
}

/**
 * How much of the correction's credit `settleFromOriginal` will cover: what
 * was paid on the original, when the correction is the same customer's. Asked
 * before the credit limit, so a customer whose part-paid bill is edited up is
 * measured on what they will owe, not on the whole of it.
 */
export async function coveredFromOriginal(
  tx: SqlDriver,
  replaced: Replaced | null,
  customerId: string | null,
  creditTotal: Money,
): Promise<Money> {
  const from = replaced?.source
  if (!from || !from.customerId || from.customerId !== customerId || creditTotal <= 0) return ZERO
  const paid = (await paidOnOriginal(tx, from.id)).reduce((t, p) => t + p.amount, 0)
  return Math.min(paid, creditTotal) as Money
}

/**
 * Money already taken against the original, set against the correction: as
 * much of it as the correction has on credit, out of the very receipts that
 * paid the original. Whatever is left over -- a correction for less, or paid
 * at the counter this time -- is the customer's, held for them as advance. A
 * correction made out to somebody else takes none of it: the money is the
 * first customer's.
 *
 * Not the customer's oldest advance first, as `applyAdvance` spends: another
 * counter may have spent that advance on a bill of its own meanwhile, and the
 * two would then have spent one receipt twice while the receipt that paid the
 * original sat unspent. Each receipt gives no more than it has left.
 */
export async function settleFromOriginal(
  tx: SqlDriver,
  replaced: Replaced,
  correction: { id: string; customerId: string | null; creditTotal: Money },
  actorId: string,
): Promise<Money> {
  let due = await coveredFromOriginal(tx, replaced, correction.customerId, correction.creditTotal) as number
  if (due <= 0) return ZERO
  let applied = 0
  for (const paid of await paidOnOriginal(tx, replaced.source!.id)) {
    if (due <= 0) break
    const left = await leftOn(tx, paid.paymentId)
    const take = Math.min(paid.amount, left, due)
    if (take <= 0) continue
    await q(tx).insert(schema.paymentAllocations)
      .values({ id: newId(), paymentId: paid.paymentId, billId: correction.id, amount: take as Money })
      .onConflictDoUpdate({
        target: [schema.paymentAllocations.paymentId, schema.paymentAllocations.billId],
        set: { amount: sql`amount + excluded.amount` },
      })
    due -= take
    applied += take
  }
  if (applied > 0) {
    await writeAudit(tx, { actorId }, {
      entity: 'bills', entityId: correction.id, action: 'update',
      after: { paid_on_original: applied, original: replaced.source!.id },
    })
  }
  return applied as Money
}

/** What a receipt has not spent on a bill still standing. */
async function leftOn(tx: SqlDriver, paymentId: string): Promise<number> {
  /* raw: a receipt less its allocations to bills that are not cancelled, the
     same rule `advanceCredit` reads. */
  const row = await tx.get<{ left: number }>(
    `SELECT pe.amount - COALESCE((
       SELECT SUM(pa.amount) FROM payment_allocations pa
         JOIN bills b ON b.id = pa.bill_id AND b.docstatus <> 2
        WHERE pa.payment_id = pe.id), 0) AS left
       FROM payment_entries pe WHERE pe.id = ?`,
    [paymentId],
  )
  return row?.left ?? 0
}

/** Carries a refusal out of a transaction, so everything inside it is undone. */
export class CorrectionUndone extends Error {
  constructor(readonly result: Refusal) {
    super(`correction refused: ${result.code}`)
    this.name = 'CorrectionUndone'
  }
}

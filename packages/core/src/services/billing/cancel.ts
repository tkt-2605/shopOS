import type { HandedOver } from '../../domain/paymentMethods.js'
import { eq, and, isNull, notInArray, sql } from 'drizzle-orm'
import type { SqlDriver } from '../../db/driver.js'
import { q, schema } from '../../db/q.js'
import {
  SUBMITTED, CANCELLED, assertCanApply, parseDocStatus,
} from '../../integrity/docstatus.js'
import { writeAudit } from '../../integrity/audit.js'
import { recheckDocStatus } from '../../integrity/transition.js'
import { reverseVoucher } from '../stock.js'
import { reverseBatches } from '../batches.js'
import { openSessionFor, postCashMovement } from '../cash.js'
import { reverseBillFulfilment } from '../documents.js'
import { closedFor } from '../books.js'
import { loadBill } from './load.js'
import type { CancelBillResult } from './types.js'
import { requirePermission } from '../../integrity/permissions.js'
import { reverseVoucherGl } from '../ledger.js'
import { arrivedWhole, takeBackSecondReversal } from './arrived.js'

/*
 * Undoing a submitted bill. Replacing one with a corrected copy is `amend.ts`.
 */

export async function cancelBill(
  db: SqlDriver,
  input: { billId: string; reason?: string; actorId: string; now?: Date },
): Promise<CancelBillResult> {
  await requirePermission(db, input.actorId, 'bill', 'cancel')
  const now = input.now ?? new Date()
  const bill = await loadBill(db, input.billId)
  assertCanApply('bill', parseDocStatus(bill.docstatus), 'cancel')

  // A bill in a closed month is in a return that has been filed.
  const closed = await closedFor(db, bill.postingDate)
  if (closed) return closed
  if (!await arrivedWhole(db, bill.id)) return { ok: false, code: 'NOT_ARRIVED' }

  const [returns] = await q(db)
    .select({ n: sql<number>`count(*)` })
    .from(schema.salesReturns)
    .where(and(
      eq(schema.salesReturns.billId, input.billId),
      eq(schema.salesReturns.docstatus, SUBMITTED),
    ))
  if ((returns?.n ?? 0) > 0) return { ok: false, code: 'HAS_RETURNS', returnCount: returns!.n }

  const [allocations] = await q(db)
    .select({ n: sql<number>`count(*)` })
    .from(schema.paymentAllocations)
    .innerJoin(schema.paymentEntries, and(
      eq(schema.paymentEntries.id, schema.paymentAllocations.paymentId),
      eq(schema.paymentEntries.docstatus, SUBMITTED),
    ))
    .where(eq(schema.paymentAllocations.billId, input.billId))
  if ((allocations?.n ?? 0) > 0) return { ok: false, code: 'HAS_PAYMENTS', paymentCount: allocations!.n }

  await db.transaction((tx) => cancelBillIn(tx, { bill, reason: input.reason, actorId: input.actorId, now }))
  await takeBackSecondReversal(db, bill.id)

  return { ok: true, billId: input.billId }
}

/**
 * The cancelling itself, inside a transaction the caller holds: stock and
 * batches back, the books reversed, the drawer's share handed back out, points
 * undone and the order given back what it took. `cancelBill` runs it after its
 * refusals; a corrected bill runs it in the same transaction that issues the
 * replacement (`correct.ts`), so the shop never holds one without the other.
 */
export async function cancelBillIn(
  tx: SqlDriver,
  input: {
    bill: { id: string; registerId: string; postingDate: string }
    reason?: string | undefined
    /** The counter whose drawer hands the money back: the bill's own, unless a
        correction raised at another counter is taking the money in there. */
    drawerRegisterId?: string
    actorId: string
    now: Date
  },
): Promise<void> {
  const { bill, now } = input
  const nowIso = now.toISOString()

  /* Everything except credit and points. Neither was posted to the session on
     the way in -- credit moved no money and points are not a tender the drawer
     holds -- so there is nothing to hand back out for them. */
  const tenders = await q(tx)
    .select({ method: schema.billPayments.method, amount: schema.billPayments.amount })
    .from(schema.billPayments)
    .where(and(
      eq(schema.billPayments.billId, bill.id),
      notInArray(schema.billPayments.method, ['credit', 'loyalty']),
    ))

  await recheckDocStatus(tx, 'bills', bill.id, 'bill', 'cancel')
  await reverseVoucher(tx, 'bill', bill.id, bill.postingDate, input.actorId)
  await reverseBatches(tx, 'bill', bill.id, bill.postingDate, input.actorId)
  await reverseVoucherGl(tx, 'bill', bill.id)

  const session = await openSessionFor(tx, input.drawerRegisterId ?? bill.registerId)
  if (session) {
    for (const tender of tenders) {
      await postCashMovement(tx, {
        sessionId: session,
        direction: 'out',
        amount: tender.amount,
        method: tender.method as HandedOver,
        sourceType: 'bill_cancel',
        sourceId: bill.id,
        userId: input.actorId,
        now,
      })
    }
  }

  // Only the part still outstanding. A return against this bill may already
  // have handed some of these points back, and taking them off `consumed` a
  // second time would invent points the customer never had.
  const redemptions = await q(tx)
    .select({
      id: schema.loyaltyRedemptions.id,
      loyaltyEntryId: schema.loyaltyRedemptions.loyaltyEntryId,
      owed: sql<number>`${schema.loyaltyRedemptions.points} - ${schema.loyaltyRedemptions.restored}`,
    })
    .from(schema.loyaltyRedemptions)
    .where(and(
      eq(schema.loyaltyRedemptions.billId, bill.id),
      isNull(schema.loyaltyRedemptions.reversedAt),
    ))

  for (const r of redemptions) {
    if (r.owed > 0) {
      await q(tx).update(schema.loyaltyEntries)
        .set({ consumed: sql`${schema.loyaltyEntries.consumed} - ${r.owed}` })
        .where(eq(schema.loyaltyEntries.id, r.loyaltyEntryId))
    }
    await q(tx).update(schema.loyaltyRedemptions)
      .set({ reversedAt: nowIso })
      .where(eq(schema.loyaltyRedemptions.id, r.id))
  }

  await q(tx).update(schema.loyaltyEntries)
    .set({ cancelledAt: nowIso })
    .where(and(
      eq(schema.loyaltyEntries.billId, bill.id),
      isNull(schema.loyaltyEntries.cancelledAt),
    ))

  /* What this bill took off an order goes back. Otherwise a cancelled bill
     leaves an order claiming it was delivered, and the goods are never sent. */
  await reverseBillFulfilment(tx, { billId: bill.id, actorId: input.actorId })

  await q(tx).update(schema.bills)
    .set({
      docstatus: CANCELLED,
      cancelledBy: input.actorId,
      cancelledAt: nowIso,
      cancelReason: input.reason ?? null,
      updatedAt: nowIso,
    })
    .where(eq(schema.bills.id, bill.id))

  await writeAudit(tx, { actorId: input.actorId }, {
    entity: 'bills', entityId: bill.id, action: 'cancel',
    docstatusFrom: SUBMITTED, docstatusTo: CANCELLED,
    after: { cancel_reason: input.reason ?? null },
  })
}

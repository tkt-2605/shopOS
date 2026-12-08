import { eq, and, isNotNull } from 'drizzle-orm'
import type { SqlDriver } from '../../db/driver.js'
import { q, schema } from '../../db/q.js'
import { businessDate } from '../../dates.js'
import { newId } from '../../ids.js'
import { type Money, ZERO, add, sub } from '../../money.js'
import { planAllocation, type PaymentAllocation } from '../../domain/credit.js'
import { SUBMITTED, CANCELLED, assertCanApply, parseDocStatus } from '../../integrity/docstatus.js'
import { writeAudit } from '../../integrity/audit.js'
import { recheckDocStatus } from '../../integrity/transition.js'
import { nextDocNo, seriesPrefix } from '../numbering.js'
import { openSessionFor, postCashMovement, type TenderMethod } from '../cash.js'
import { loadOpenBills } from './outstanding.js'
import { closedFor, type PeriodClosed } from '../books.js'
import { requirePermission } from '../../integrity/permissions.js'
import { postVoucherGl, reverseVoucherGl } from '../ledger.js'
import { requireMayTakeMoney } from '../extraCounters.js'

/*
 * Taking a payment, posting a return's credit against what is owed, and
 * cancelling a receipt taken by mistake.
 */

export type ReceiptMethod = Exclude<TenderMethod, 'credit' | 'loyalty'>

export interface RecordPaymentInput {
  customerId: string
  amount: Money
  method: ReceiptMethod
  reference?: string
  notes?: string
  /** Omit to settle oldest bills first, which is what clearing khata means. */
  allocations?: PaymentAllocation[]
  registerPrefix?: string
  registerId?: string
  actorId: string
  now?: Date
}

export type RecordPaymentResult =
  | { ok: true; paymentId: string; docNo: string; allocated: Money; unallocated: Money; allocations: PaymentAllocation[] }
  | { ok: false; code: 'INVALID_AMOUNT' }
  | { ok: false; code: 'OVER_ALLOCATED'; billId: string; requested: Money; due: Money }
  | { ok: false; code: 'ALLOCATION_EXCEEDS_PAYMENT'; payment: Money; allocated: Money }

/**
 * A receipt is created complete — there is no half-taken payment to build up, so
 * it goes straight to submitted. Correction is cancel, which releases the
 * allocations because every outstanding query joins on docstatus = 1.
 */
export async function recordPayment(db: SqlDriver, input: RecordPaymentInput): Promise<RecordPaymentResult> {
  await requirePermission(db, input.actorId, 'payment', 'create')
  await requireMayTakeMoney(db)
  if (input.amount <= 0) return { ok: false, code: 'INVALID_AMOUNT' }

  /* A share of nothing or less is not a share. A negative one also lowered the
     total the check below compares against the payment, so ₹150 to one bill
     and −₹50 to another passed as a ₹100 receipt. */
  if (input.allocations?.some((a) => a.amount <= 0)) return { ok: false, code: 'INVALID_AMOUNT' }

  const now = input.now ?? new Date()
  const paymentId = newId()
  const nowIso = now.toISOString()
  const postingDate = businessDate(now)
  let docNo = ''
  let allocations: PaymentAllocation[] = []
  let unallocated: Money = ZERO

  /* Planned inside the transaction, against what is owed as of the write. Read
     before it, two receipts taken one after the other could both be measured
     against the same balance and together settle more than was due. */
  const refused = await db.transaction(async (tx): Promise<RecordPaymentResult | null> => {
    const openBills = await loadOpenBills(tx, input.customerId)

    if (input.allocations) {
      // One share per bill: the same bill named twice passed the due check once per entry.
      const byBill = new Map<string, Money>()
      for (const alloc of input.allocations) {
        byBill.set(alloc.billId, add(byBill.get(alloc.billId) ?? ZERO, alloc.amount))
      }
      const requested = add(...byBill.values())
      if (requested > input.amount) {
        return { ok: false, code: 'ALLOCATION_EXCEEDS_PAYMENT', payment: input.amount, allocated: requested }
      }
      for (const [billId, amount] of byBill) {
        const bill = openBills.find((b) => b.id === billId)
        const due = bill ? sub(bill.creditTotal, bill.allocated) : ZERO
        if (amount > due) {
          return { ok: false, code: 'OVER_ALLOCATED', billId, requested: amount, due }
        }
      }
      allocations = [...byBill].map(([billId, amount]) => ({ billId, amount }))
      unallocated = sub(input.amount, requested)
    } else {
      const plan = planAllocation(input.amount, openBills)
      allocations = plan.allocations
      unallocated = plan.unallocated
    }

    docNo = await nextDocNo(
      tx, 'payment', input.registerPrefix ?? await seriesPrefix(tx, 'MR'), now,
    )

    await q(tx).insert(schema.paymentEntries).values({
      id: paymentId,
      docNo,
      docstatus: SUBMITTED,
      partyType: 'customer',
      customerId: input.customerId,
      postingDate,
      method: input.method,
      amount: input.amount,
      reference: input.reference ?? null,
      notes: input.notes ?? null,
      createdBy: input.actorId,
      createdAt: nowIso,
      updatedAt: nowIso,
    })

    for (const alloc of allocations) {
      await q(tx).insert(schema.paymentAllocations).values({
        id: newId(),
        paymentId,
        billId: alloc.billId,
        amount: alloc.amount,
      })
    }
    await postVoucherGl(tx, 'payment', paymentId)

    if (input.registerId && input.method !== 'adjustment') {
      const session = await openSessionFor(tx, input.registerId)
      if (session) {
        await postCashMovement(tx, {
          sessionId: session,
          direction: 'in',
          amount: input.amount,
          method: input.method,
          sourceType: 'customer_receipt',
          sourceId: paymentId,
          reference: input.reference ?? null,
          userId: input.actorId,
          now,
        })
      }
    }

    await writeAudit(tx, { actorId: input.actorId }, {
      entity: 'payment_entries', entityId: paymentId, action: 'submit',
      docstatusTo: SUBMITTED,
      after: { amount: input.amount, allocations: allocations.length },
    })
    return null
  })
  if (refused) return refused

  return { ok: true, paymentId, docNo, allocated: sub(input.amount, unallocated), unallocated, allocations }
}

/**
 * A receipt raised by something else, inside that thing's transaction.
 *
 * A refund put back on the khata is a receipt against the customer: the goods
 * came back, so the money they owe for them goes away. Written here rather than
 * through `recordPayment` so it commits or rolls back with the return itself —
 * a return that posted stock but left the customer still owing for it is the
 * one outcome worth being paranoid about.
 *
 * The method is `adjustment` because no money moved: nothing goes in the drawer
 * and nothing comes out of it.
 */
export async function postCreditNote(
  tx: SqlDriver,
  input: {
    customerId: string
    amount: Money
    reference: string
    notes?: string | null
    registerPrefix?: string
    /** The bill this note settles before any other: the one the goods came back from. */
    firstBillId?: string
    actorId: string
    now: Date
  },
): Promise<{ paymentId: string; docNo: string; allocated: Money }> {
  const openBills = await loadOpenBills(tx, input.customerId)
  const plan = planAllocation(input.amount, openBills, input.firstBillId)

  const paymentId = newId()
  const nowIso = input.now.toISOString()
  const docNo = await nextDocNo(
    tx, 'payment', input.registerPrefix ?? await seriesPrefix(tx, 'MR'), input.now,
  )

  await q(tx).insert(schema.paymentEntries).values({
    id: paymentId,
    docNo,
    docstatus: SUBMITTED,
    partyType: 'customer',
    customerId: input.customerId,
    postingDate: businessDate(input.now),
    method: 'adjustment',
    amount: input.amount,
    reference: input.reference,
    notes: input.notes ?? null,
    createdBy: input.actorId,
    createdAt: nowIso,
    updatedAt: nowIso,
  })

  for (const alloc of plan.allocations) {
    await q(tx).insert(schema.paymentAllocations).values({
      id: newId(),
      paymentId,
      billId: alloc.billId,
      amount: alloc.amount,
    })
  }

  await writeAudit(tx, { actorId: input.actorId }, {
    entity: 'payment_entries', entityId: paymentId, action: 'submit',
    docstatusTo: SUBMITTED,
    after: { amount: input.amount, reference: input.reference },
  })

  return { paymentId, docNo, allocated: plan.allocated }
}

export type CancelPaymentResult =
  | { ok: true; paymentId: string }
  | PeriodClosed
  /**
   * The money this receipt left unspent has since been handed back to the
   * customer. Cancelling it would leave them owing that much with nothing on
   * the khata to say so; the refund is cancelled first.
   */
  | { ok: false; code: 'ADVANCE_REFUNDED'; refunded: Money }

export async function cancelPayment(
  db: SqlDriver,
  input: { paymentId: string; reason?: string; actorId: string; now?: Date },
): Promise<CancelPaymentResult> {
  await requirePermission(db, input.actorId, 'payment', 'cancel')
  const now = input.now ?? new Date()
  const [row] = await q(db)
    .select({
      docstatus: schema.paymentEntries.docstatus,
      postingDate: schema.paymentEntries.postingDate,
      customerId: schema.paymentEntries.customerId,
      partyType: schema.paymentEntries.partyType,
      direction: schema.paymentEntries.direction,
    })
    .from(schema.paymentEntries)
    .where(eq(schema.paymentEntries.id, input.paymentId))
  if (!row) throw new Error(`unknown payment: ${input.paymentId}`)
  assertCanApply('payment', parseDocStatus(row.docstatus), 'cancel')
  const closed = await closedFor(db, row.postingDate)
  if (closed) return closed

  return db.transaction(async (tx): Promise<CancelPaymentResult> => {
    await recheckDocStatus(tx, 'payment_entries', input.paymentId, 'payment', 'cancel')
    if (row.partyType === 'customer' && row.direction === 'in' && row.customerId) {
      const refunded = await refundedOutOf(tx, row.customerId, input.paymentId)
      if (refunded > 0) return { ok: false, code: 'ADVANCE_REFUNDED', refunded }
    }
    await q(tx).update(schema.paymentEntries)
      .set({ docstatus: CANCELLED, updatedAt: now.toISOString() })
      .where(eq(schema.paymentEntries.id, input.paymentId))
    await reverseVoucherGl(tx, 'payment', input.paymentId)
    await undoDrawer(tx, input.paymentId, input.actorId, now)
    /* A customer archived once they were settled owes again now. Archived,
       they are on no list and in no total, so the debt would be on no screen;
       they come back onto the lists with it. */
    if (row.customerId) {
      await q(tx).update(schema.customers)
        .set({ deletedAt: null, updatedAt: now.toISOString() })
        .where(and(eq(schema.customers.id, row.customerId), isNotNull(schema.customers.deletedAt)))
    }
    await writeAudit(tx, { actorId: input.actorId }, {
      entity: 'payment_entries', entityId: input.paymentId, action: 'cancel',
      docstatusFrom: SUBMITTED, docstatusTo: CANCELLED,
      after: { cancel_reason: input.reason ?? null },
    })
    return { ok: true, paymentId: input.paymentId }
  })
}

/**
 * How much of what has been handed back to the customer this receipt's
 * unspent money is all that covers: what the refunds come to beyond what the
 * customer's other receipts hold unspent. Zero when cancelling it leaves no
 * refund uncovered.
 */
async function refundedOutOf(tx: SqlDriver, customerId: string, paymentId: string): Promise<Money> {
  /* raw: receipts less their allocations to bills still standing, as
     `advanceCredit` reads them, without its clamp at zero. */
  const r = await tx.get<{ others: number; mine: number; out: number }>(
    `WITH left AS (
       SELECT pe.id, pe.amount - COALESCE((
         SELECT SUM(pa.amount) FROM payment_allocations pa
           JOIN bills b ON b.id = pa.bill_id AND b.docstatus <> 2
          WHERE pa.payment_id = pe.id), 0) AS amount
         FROM payment_entries pe
        WHERE pe.customer_id = ? AND pe.party_type = 'customer' AND pe.docstatus = 1 AND pe.direction = 'in'
     )
     SELECT COALESCE((SELECT SUM(MAX(amount, 0)) FROM left WHERE id <> ?), 0) AS others,
            COALESCE((SELECT MAX(amount, 0) FROM left WHERE id = ?), 0) AS mine,
            COALESCE((SELECT SUM(amount) FROM payment_entries
                       WHERE customer_id = ? AND party_type = 'customer' AND docstatus = 1 AND direction = 'out'), 0) AS out`,
    [customerId, paymentId, paymentId, customerId],
  )
  if (!r || r.mine <= 0) return ZERO
  return Math.max(0, Math.min(r.mine, r.out - r.others)) as Money
}

/**
 * The drawer told: what this payment put in or took out goes back the other
 * way, into the drawer open now at the counter it went through. Left out, a
 * cancelled cash receipt stayed in the evening's expected count and the drawer
 * came up short by it, as a cancelled refund once did (`returns/cancel.ts`).
 */
async function undoDrawer(tx: SqlDriver, paymentId: string, actorId: string, now: Date): Promise<void> {
  const moved = await q(tx)
    .select({
      registerId: schema.cashSessions.registerId,
      direction: schema.cashMovements.direction,
      amount: schema.cashMovements.amount,
      method: schema.cashMovements.method,
      sourceType: schema.cashMovements.sourceType,
    })
    .from(schema.cashMovements)
    .innerJoin(schema.cashSessions, eq(schema.cashSessions.id, schema.cashMovements.sessionId))
    .where(eq(schema.cashMovements.sourceId, paymentId))
  for (const m of moved) {
    if (m.sourceType.endsWith('_cancel')) continue
    const session = await openSessionFor(tx, m.registerId)
    if (!session) continue
    await postCashMovement(tx, {
      sessionId: session,
      direction: m.direction === 'in' ? 'out' : 'in',
      amount: m.amount,
      method: m.method as ReceiptMethod,
      sourceType: `${m.sourceType}_cancel`,
      sourceId: paymentId,
      userId: actorId,
      now,
    })
  }
}

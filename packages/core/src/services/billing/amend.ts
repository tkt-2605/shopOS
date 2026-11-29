import { eq } from 'drizzle-orm'
import type { SqlDriver } from '../../db/driver.js'
import { q, schema } from '../../db/q.js'
import { SUBMITTED, assertAmendable, parseDocStatus } from '../../integrity/docstatus.js'
import { writeAudit } from '../../integrity/audit.js'
import { requirePermission } from '../../integrity/permissions.js'
import type { PriceSource } from '../../domain/pricing.js'
import { createBill } from './draft.js'
import { loadBill } from './load.js'
import { refusedCorrection } from './correctGuards.js'
import type { AmendBillResult } from './types.js'

/**
 * Editing a bill: its items, prices, discount, customer and notes copied into a
 * draft at the counter, dated as the original was, that names the bill it
 * corrects. An administrator's alone (`bill: amend`).
 *
 * A bill still standing is not touched here. It stays issued, with its stock,
 * its payment and its place in the books, until the corrected one is paid; then
 * `submitBill` cancels it and issues the correction in one transaction
 * (`correct.ts`), and money already taken against it is set against the new
 * one. A correction abandoned halfway leaves the original as it was. A bill
 * already cancelled can be corrected the same way, as it always could.
 *
 * Refused before any draft is made: a bill with goods taken back against it
 * (the return is against its lines, which the correction would not have), one
 * in a closed month, and one already corrected or being corrected.
 */
export async function amendBill(
  db: SqlDriver,
  input: {
    billId: string
    /**
     * The counter the corrected bill is raised at: this till's. Left out, the
     * original's -- right on a till that has only ever had one counter, and
     * wrong anywhere else. A corrected bill is a new bill made here, and its
     * number comes from this counter's series; taking it from the original's
     * counter had a till mint numbers in another till's series, which is two
     * machines on one counter -- two counters correcting one bill while apart
     * both raised the same number, and one of the two never reached the shop.
     */
    registerId?: string
    actorId: string
    now?: Date
  },
): Promise<AmendBillResult> {
  await requirePermission(db, input.actorId, 'bill', 'amend')
  // The new draft is made by `createBill`, which asks `requireMayTakeMoney`.
  const source = await loadBill(db, input.billId)
  const status = parseDocStatus(source.docstatus)
  if (status !== SUBMITTED) assertAmendable('bill', status)
  const refused = await refusedCorrection(db, { id: input.billId, docstatus: source.docstatus, postingDate: source.postingDate })
  if (refused) return refused

  const lines = await q(db)
    .select({
      productId: schema.billItems.productId,
      saleUnit: schema.billItems.saleUnit,
      qty: schema.billItems.qty,
      rate: schema.billItems.rate,
      discount: schema.billItems.discount,
      priceSource: schema.billItems.priceSource,
      priceSourceId: schema.billItems.priceSourceId,
      rateIncludesTax: schema.billItems.rateIncludesTax,
    })
    .from(schema.billItems)
    .where(eq(schema.billItems.billId, input.billId))
    .orderBy(schema.billItems.idx)

  /* Everything the original charged, to the paisa.
     The line discount was being selected and then dropped on the floor, and the
     notes were never read at all -- so amending a bill of 1,000 rupees less 100
     produced a draft for the full 1,000, with tax on the full 1,000. A shop
     correcting one line of a discounted bill handed the customer a *larger*
     bill than the one being corrected, and the discount had to be found on the
     cancelled copy and typed in again.

     ── Why the bill discount is not passed as a bill discount ──────────────
     `computeTotals` spreads a bill-level discount across the lines that may
     carry it, and `bill_items.discount` is stored as the line's own discount
     *plus* its share of that spread. The split is not recoverable from the
     stored row: the shares are apportioned by weights that are themselves
     computed from the own-discounts. So carrying the line discounts and the
     bill discount would subtract the same money twice -- 1,000 less 100 would
     amend to 900 less another 100. The first version of this did exactly that
     and the test below caught it.

     Carrying the stored line discounts alone reproduces the original exactly:
     every line's net, taxable value and tax are identical, and so is the total.
     What is not reproduced is the presentation -- the amendment shows the whole
     reduction against the lines rather than some of it on the bill. That is a
     difference in how it reads, not in what is owed, and it is the honest one
     of the two available answers.

     ── Why the posting date is carried ─────────────────────────────────────
     A correction is dated as the bill it corrects, so the sale stays in the
     day and the return period it happened in; the administrator may change
     it at the counter. Under GST there is no amended invoice, only a
     cancellation and a fresh one, which is why it still takes a number of its
     own. The books bind it: a date inside a closed period is refused, on the
     draft and again when it is paid. */
  const created = await createBill(db, {
    registerId: input.registerId ?? source.registerId,
    customerId: source.customerId,
    /* The order comes with it. Cancelling the original gave the order back what
       it had taken, so an amendment that dropped the link would leave the order
       open for goods the shop is about to send out again. An order cancelled
       since is left behind: it takes no deliveries (`applyBillFulfilment`). */
    convertedFrom: await standingOrder(db, source.convertedFrom),
    /* Its rates are the original's, not today's: see `carriesRates`. */
    carriesRates: true,
    /* Each rate as already decided, with where it came from, rather than as a
       rate typed now. Passing them as typed rates put every line of every
       amendment down as a cashier's override -- against the wrong name -- and,
       once the services checked roles, refused a cashier who may amend a bill
       but not set prices. The original was priced by whoever was allowed to;
       carrying it is not a new price decision. */
    lines: lines.map((l) => ({
      productId: l.productId,
      saleUnit: l.saleUnit,
      qty: l.qty,
      resolved: {
        rate: l.rate,
        source: l.priceSource as PriceSource,
        sourceId: l.priceSourceId,
        includesTax: l.rateIncludesTax === 1,
      },
      discount: l.discount,
    })),
    ...(source.notes !== null ? { notes: source.notes } : {}),
    postingDate: source.postingDate,
    amendedFrom: input.billId,
    actorId: input.actorId,
    ...(input.now ? { now: input.now } : {}),
  })

  if (!created.ok) return created

  await writeAudit(db, { actorId: input.actorId }, {
    entity: 'bills', entityId: created.billId, action: 'amend',
    after: { amended_from: input.billId },
  })

  return created
}

/** The order, if it still stands; null for one cancelled or gone. */
async function standingOrder(db: SqlDriver, documentId: string | null): Promise<string | null> {
  if (!documentId) return null
  const [order] = await q(db)
    .select({ docstatus: schema.documents.docstatus })
    .from(schema.documents)
    .where(eq(schema.documents.id, documentId))
  return order?.docstatus === SUBMITTED ? documentId : null
}

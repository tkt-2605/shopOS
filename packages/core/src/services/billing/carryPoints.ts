import { and, asc, eq, isNull } from 'drizzle-orm'
import type { SqlDriver } from '../../db/driver.js'
import { q, schema } from '../../db/q.js'
import { newId } from '../../ids.js'

/**
 * Points the original earned and the customer has already spent move onto
 * what its correction earns.
 *
 * Cancelling the original cancels the entry it earned, and the redemptions on
 * other bills that took from that entry stay where they were: spent from an
 * entry that no longer counts. The correction then earns its own entry, whole
 * and unspent -- so the customer had those points twice. Moving the spending
 * across is what makes an edit change nothing a customer did not change.
 *
 * Moved as records, not figures: a redemption's `loyalty_entry_id` is what
 * `reconcileLoyalty` derives each entry's `consumed` from, so after this the
 * stored figures and the derived ones agree on every till. A redemption that
 * fits moves whole (its `restored` with it); one that does not is split, the
 * part left behind keeping what returns gave back.
 *
 * What does not fit -- the correction earned less, or went to another
 * customer -- stays spent from the cancelled entry, which is what a return
 * does with points already spent (`domain/returns.ts`, *removable*): the shop
 * forgoes them rather than taking points back from a customer's later visits.
 */
export async function carrySpentPoints(tx: SqlDriver, originalId: string, correctionId: string): Promise<number> {
  const entryOf = async (billId: string, standing: boolean) => (await q(tx)
    .select({
      id: schema.loyaltyEntries.id,
      customerId: schema.loyaltyEntries.customerId,
      points: schema.loyaltyEntries.points,
      consumed: schema.loyaltyEntries.consumed,
    })
    .from(schema.loyaltyEntries)
    .where(and(
      eq(schema.loyaltyEntries.billId, billId),
      standing ? isNull(schema.loyaltyEntries.cancelledAt) : undefined,
    )))[0]

  const from = await entryOf(originalId, false)
  const to = await entryOf(correctionId, true)
  if (!from || !to || from.customerId !== to.customerId || from.consumed === 0) return 0

  const spent = await q(tx)
    .select({
      id: schema.loyaltyRedemptions.id,
      customerId: schema.loyaltyRedemptions.customerId,
      billId: schema.loyaltyRedemptions.billId,
      points: schema.loyaltyRedemptions.points,
      restored: schema.loyaltyRedemptions.restored,
      createdAt: schema.loyaltyRedemptions.createdAt,
    })
    .from(schema.loyaltyRedemptions)
    .where(and(
      eq(schema.loyaltyRedemptions.loyaltyEntryId, from.id),
      isNull(schema.loyaltyRedemptions.reversedAt),
    ))
    .orderBy(asc(schema.loyaltyRedemptions.createdAt), asc(schema.loyaltyRedemptions.id))

  let room = to.points - to.consumed
  let moved = 0
  for (const r of spent) {
    if (room <= 0) break
    const owed = r.points - r.restored
    if (owed <= 0) continue
    const take = Math.min(owed, room)
    if (take === owed) {
      await q(tx).update(schema.loyaltyRedemptions)
        .set({ loyaltyEntryId: to.id })
        .where(eq(schema.loyaltyRedemptions.id, r.id))
    } else {
      /* The new row's id is a UUIDv7 taken now, so it sorts after the one it
         came out of: `restorePoints` and its reconciliation spread what
         returns give back over a bill's redemptions oldest first, and the
         part left behind is the one already carrying `restored`. */
      await q(tx).update(schema.loyaltyRedemptions)
        .set({ points: r.points - take })
        .where(eq(schema.loyaltyRedemptions.id, r.id))
      await q(tx).insert(schema.loyaltyRedemptions).values({
        id: newId(), customerId: r.customerId, billId: r.billId, loyaltyEntryId: to.id,
        points: take, restored: 0, createdAt: r.createdAt,
      })
    }
    room -= take
    moved += take
  }

  if (moved > 0) {
    await q(tx).update(schema.loyaltyEntries)
      .set({ consumed: from.consumed - Math.min(moved, from.consumed) })
      .where(eq(schema.loyaltyEntries.id, from.id))
    await q(tx).update(schema.loyaltyEntries)
      .set({ consumed: to.consumed + moved })
      .where(eq(schema.loyaltyEntries.id, to.id))
  }
  return moved
}

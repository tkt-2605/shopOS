import { Fragment } from 'react'
import type { LineSlot, LineSlotContext } from './slots/types'
import { batchSlot } from './slots/batch'
import { shortSlot } from './slots/short'
import { priceSplitSlot } from './slots/priceSplit'

/**
 * What a feature shows under a line of the bill on screen, in one list.
 *
 * The cart table writes out the line's own cells -- unit, quantity, MRP, rate,
 * amount -- and nothing a feature adds. A feature that has something to say
 * about a line (which batch it comes from, that the shelf cannot cover it, a
 * free quantity) is a slot here: when it shows, and what. Taking a feature
 * out is taking its file and its line below out (roadmap Phase 2, "slots on
 * the billing screen").
 */

export type { LineSlot, LineSlotContext }

/** In the order they stand under the line's name. */
export const LINE_SLOTS: readonly LineSlot[] = [batchSlot, priceSplitSlot, shortSlot]

export function LineSlots(ctx: LineSlotContext) {
  return <>{LINE_SLOTS.filter((s) => s.shows(ctx)).map((s) => <Fragment key={s.key}>{s.render(ctx)}</Fragment>)}</>
}

import { findAllByBarcode, type ProductListItem, type SqlDriver } from '@shopos/core'

/**
 * What a screen's scan box does with what a scan or Enter found, in one place:
 * Billing, Stock In and the order and quotation desk all add an item the same
 * way. A code on several items asks which (069), a family's name asks which
 * variant, one item goes on, and nothing found is said.
 *
 * `scanned` is the same for a code that never reached the scan box -- scanned
 * while the cursor was in a quantity box (`ui/qtyBox.ts`).
 */
export function scanTake(db: SqlDriver, how: {
  choice: { ask: (rows: ProductListItem[], code: string) => boolean; askFamily: (p: ProductListItem) => boolean }
  add: (p: ProductListItem) => unknown
  clear: () => void
  notFound: (typed: string) => void
}) {
  const found = (rows: ProductListItem[], typed: string): unknown => {
    if (how.choice.ask(rows, typed)) return
    const [hit] = rows
    if (hit) return how.choice.askFamily(hit) ? how.clear() : how.add(hit)
    how.clear()
    if (typed) how.notFound(typed)
  }
  return {
    found,
    scanned: async (code: string) => found(await findAllByBarcode(db, code), code),
  }
}

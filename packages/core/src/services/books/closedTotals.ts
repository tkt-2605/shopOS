import type { SqlDriver } from '../../db/driver.js'

/**
 * What the books held for a closed period, at the moment it was closed.
 *
 * Closing binds what this till does (`books.ts`), but sync applies rows, not
 * services: a counter that was cut off billed through the month, and when the
 * line comes back its bills arrive dated inside books the owner has already
 * closed. Refusing them would lose real sales, so they land -- and the closed
 * figures move with nobody told. The long-sleep test found it (4 Dec).
 *
 * So the totals are kept beside the date when the books are closed, and
 * `discrepancies/closedBooksChanged.ts` compares them with what the books hold
 * now. One shop setting, replicated like the date itself; no migration.
 */

export const BOOKS_CLOSED_TOTALS = 'books_closed_totals'

export interface ClosedTotals {
  /** The period these are for: everything dated on or before it. */
  through: string
  /** When they were taken. */
  at: string
  /** Ledger lines dated in the period, and what they debit. */
  entries: number
  debit: number
  /** Issued bills dated in the period, by counter: how many, and what they came to. */
  counters: Record<string, { bills: number; total: number }>
}

export async function closedTotals(db: SqlDriver, through: string, at: string): Promise<ClosedTotals> {
  // raw: two aggregates over the period, by date and by counter.
  const gl = await db.get<{ n: number; d: number }>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(debit), 0) AS d FROM gl_entries WHERE posting_date <= ?`, [through])
  const rows = await db.query<{ register_id: string; n: number; t: number }>(
    `SELECT register_id, COUNT(*) AS n, COALESCE(SUM(grand_total), 0) AS t
       FROM bills WHERE docstatus = 1 AND posting_date <= ? GROUP BY register_id`, [through])
  const counters: ClosedTotals['counters'] = {}
  for (const r of rows) counters[r.register_id] = { bills: r.n, total: r.t }
  return { through, at, entries: gl?.n ?? 0, debit: gl?.d ?? 0, counters }
}

/** The totals kept when the books were last closed, or null if none were. */
export function readClosedTotals(raw: string | null): ClosedTotals | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<ClosedTotals>
    return typeof v.through === 'string' && typeof v.entries === 'number' && typeof v.debit === 'number'
      ? { through: v.through, at: String(v.at ?? ''), entries: v.entries, debit: v.debit, counters: v.counters ?? {} }
      : null
  } catch {
    return null
  }
}

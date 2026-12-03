import type { SqlDriver } from '../../db/driver.js'
import { formatWithSymbol, type Money } from '../../money.js'
import { getSetting } from '../settings.js'
import { booksClosedThrough } from '../books.js'
import { BOOKS_CLOSED_TOTALS, closedTotals, readClosedTotals } from '../books/closedTotals.js'
import type { Discrepancy } from './types.js'

/**
 * Closed books whose figures moved after they were closed.
 *
 * Nothing on this till can post into a closed period (`books.ts`), so a change
 * there arrived by sync: a counter that was cut off while it billed, or one that
 * cancelled a bill before it heard the books were closed. Sync is right to take
 * them -- they are real sales -- and this is how the owner hears that a month
 * already signed off has changed, by how much, and from which counter.
 *
 * Only for a close recorded with its totals (from 0.8.6); books closed before
 * that have nothing to compare with and say nothing.
 */
export async function closedBooksChanged(db: SqlDriver): Promise<Discrepancy[]> {
  const kept = readClosedTotals(await getSetting(db, BOOKS_CLOSED_TOTALS))
  const through = await booksClosedThrough(db)
  if (kept === null || through === null || kept.through !== through) return []

  const now = await closedTotals(db, through, kept.at)
  if (now.entries === kept.entries && now.debit === kept.debit) return []

  // raw: the counters' names, for a sentence.
  const names = new Map((await db.query<{ id: string; name: string }>(`SELECT id, name FROM registers`)).map((r) => [r.id, r.name]))
  const moved: string[] = []
  for (const id of new Set([...Object.keys(kept.counters), ...Object.keys(now.counters)])) {
    const was = kept.counters[id] ?? { bills: 0, total: 0 }
    const is = now.counters[id] ?? { bills: 0, total: 0 }
    if (was.bills === is.bills && was.total === is.total) continue
    const diff = (is.total - was.total) as Money
    moved.push(`${names.get(id) ?? 'a counter'}: ${was.bills} bill(s) became ${is.bills}, `
      + `${diff >= 0 ? `${formatWithSymbol(diff)} more` : `${formatWithSymbol((-diff) as Money)} less`}`)
  }
  const debitMoved = (now.debit - kept.debit) as Money
  return [{
    key: `closed_books_changed:${through}:${now.entries}:${now.debit}`,
    kind: 'closed_books_changed',
    area: 'books',
    at: null,
    amount: (Math.abs(debitMoved) as Money),
    title: `The books closed through ${through} changed after they were closed`,
    detail: `When they were closed they held ${kept.entries} ledger line(s); now ${now.entries}`
      + `${moved.length ? `. ${moved.join('; ')}` : ''}. `
      + 'These arrived from another till that had been cut off, or that had not yet heard the books were closed.',
    action: 'Check the closed period again. If a return was already filed for it, the late bills belong in the '
      + 'next one (ask your accountant). When it is settled, close the books again to record the new figures.',
    refs: [],
  }]
}

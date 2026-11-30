import type { SqlDriver } from '../../db/driver.js'
import { formatWithSymbol, type Money } from '../../money.js'
import type { Discrepancy } from './types.js'

/**
 * One bill's money handed back out of the drawers more than once: the bill was
 * cancelled (or corrected, which cancels it) on two counters while they could
 * not reach each other.
 *
 * The books reverse a bill once, wherever it is cancelled -- their ids are the
 * bill's (`ledger/post.ts`) -- but each counter that cancelled it gave the
 * money back out of a drawer, and the drawers keep every movement (they merge
 * by union, `sync/record.ts`). So the drawers are short of the books by the
 * extra refund. Whether the cash really went out twice only the people at the
 * counters know, so this says what happened and leaves the books alone.
 */
export async function handedBackTwice(db: SqlDriver): Promise<Discrepancy[]> {
  // raw: sums per bill across its tenders and the drawers' movements.
  const rows = await db.query<{
    id: string; doc_no: string; customer_name: string | null
    paid: number; handed_back: number; times: number; last_at: string
  }>(
    `SELECT b.id, b.doc_no, b.customer_name,
            (SELECT COALESCE(SUM(p.amount), 0) FROM bill_payments p
              WHERE p.bill_id = b.id AND p.method NOT IN ('credit', 'loyalty')) AS paid,
            SUM(m.amount) AS handed_back, COUNT(DISTINCT m.session_id || ':' || m.created_at) AS times,
            MAX(m.created_at) AS last_at
       FROM bills b
       JOIN cash_movements m ON m.source_type = 'bill_cancel' AND m.source_id = b.id AND m.direction = 'out'
      WHERE b.docstatus = 2
      GROUP BY b.id
     HAVING SUM(m.amount) > paid`)
  return rows.map((r) => {
    const over = (r.handed_back - r.paid) as Money
    return {
      key: `cancelled_twice:${r.id}:${r.handed_back}`,
      kind: 'cancelled_twice',
      area: 'money',
      at: r.last_at,
      amount: over,
      title: `Bill ${r.doc_no}'s money was handed back twice`,
      detail: `Bill ${r.doc_no}${r.customer_name ? ` (${r.customer_name})` : ''} took ${formatWithSymbol(r.paid as Money)}; `
        + `${formatWithSymbol(r.handed_back as Money)} went back out of the drawers when it was cancelled, `
        + `${formatWithSymbol(over)} more than it took.`,
      action: 'Two counters cancelled or corrected this bill while they could not reach each other, and each gave '
        + 'the money back. Ask at both counters: if the customer was paid twice, recover it; if not, the drawer '
        + 'count will show the difference.',
      refs: [r.doc_no],
    }
  })
}

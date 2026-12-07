import type { SqlDriver } from '../../db/driver.js'
import type { Money } from '../../money.js'
import type { Discrepancy } from './types.js'

/**
 * Rows that name a document this till does not have.
 *
 * Ten columns point at "some row of some kind": a ledger entry names its
 * voucher by type and id, a stock movement its bill or entry, a drawer movement
 * the payment it came from. SQLite cannot hold a foreign key to "whichever
 * table the type says", so nothing stops one naming a document that is not
 * there -- and the figures that depend on it are then wrong with nothing to
 * look up. `integrity/links.ts` only guards deletes; `books_missing` finds a
 * document with no ledger lines but not ledger lines with no document. This is
 * the other direction (schema review, 2 Dec; roadmap Phase 1).
 *
 * One finding per kind of row and kind of document, never one per row: a sync
 * cut off halfway can leave many rows waiting for their document, and the
 * shopkeeper needs one sentence, not two hundred. Usually that is all it is,
 * and it clears when the sync finishes.
 *
 * A kind this build does not know -- written by a later one -- is passed over,
 * not reported: not knowing where it points is not knowing it points nowhere.
 */

interface Link {
  /** The table holding the loose reference. */
  from: string
  /** What its rows are, for a person: "entries in the books". */
  rows: string
  column: string
  /** The column that says which kind of document `column` names. Absent: always `to`. */
  kindColumn?: string
  /**
   * For each kind, the table its id is in and what to call it, and -- when the
   * column holds more than the id -- how to read the id out of it.
   */
  to: Record<string, Target>
  /** Extra condition the target row must meet besides its id, in terms of `x` (from) and `t` (target). */
  also?: string
  /** A figure worth showing: the money these rows carry. */
  amount?: string
  /** When the rows were written; false for a table that does not record it. */
  at?: false
}

interface Target { table: string; what: string; idIn?: (column: string) => string }

const BILL = { table: 'bills', what: 'a bill' }
const RETURN = { table: 'sales_returns', what: 'a return' }
const ENTRY = { table: 'stock_entries', what: 'a stock entry' }
const PAYMENT = { table: 'payment_entries', what: 'a payment' }

/** A stock movement's own type, and the reversal and duplicate-reversal types derived from it (`stockReversals.ts`). */
const withReversals = (base: Record<string, Target>): Record<string, Target> =>
  Object.fromEntries(Object.entries(base).flatMap(([k, v]) => [[k, v], [`${k}_reversal`, v], [`${k}_voided`, v]]))

/** Every loose reference. A new one is a new line here. */
export const LOOSE_LINKS: readonly Link[] = [
  {
    from: 'gl_entries', rows: 'entries in the books', column: 'voucher_id', kindColumn: 'voucher_type',
    to: {
      bill: BILL, sales_return: RETURN, payment: PAYMENT, stock_entry: ENTRY,
      cash_session: { table: 'cash_sessions', what: 'a drawer session' },
      cash_payout: { table: 'cash_movements', what: 'a cash payout' },
      /* `<supplier>:<n>`: an opening balance is posted again each time it is
         corrected (`ledger/vouchers.ts`), so the supplier is before the colon. */
      supplier_opening: {
        table: 'suppliers', what: 'a supplier',
        idIn: (c) => `substr(${c}, 1, instr(${c} || ':', ':') - 1)`,
      },
    },
    amount: 'x.debit',
  },
  {
    from: 'stock_ledger', rows: 'stock movements', column: 'location_id',
    to: { location: { table: 'locations', what: 'a place stock is kept' } },
  },
  {
    from: 'batch_movements', rows: 'batch movements', column: 'location_id',
    to: { location: { table: 'locations', what: 'a place stock is kept' } },
  },
  {
    /* Every account the books post to has its row (089): a posting to an
       account nobody can see in the list is money in a drawer with no label. */
    from: 'gl_entries', rows: 'entries in the books', column: 'account',
    to: { account: { table: 'accounts', what: 'an account' } },
    amount: 'x.debit',
  },
  {
    from: 'gl_entries', rows: 'entries in the books', column: 'party_id', kindColumn: 'party_type',
    to: { customer: { table: 'customers', what: 'a customer' }, supplier: { table: 'suppliers', what: 'a supplier' } },
    amount: 'x.debit',
  },
  {
    from: 'stock_ledger', rows: 'stock movements', column: 'voucher_id', kindColumn: 'voucher_type',
    to: withReversals({ bill: BILL, sales_return: RETURN, stock_entry: ENTRY }),
  },
  {
    from: 'batch_movements', rows: 'batch movements', column: 'voucher_id', kindColumn: 'voucher_type',
    to: withReversals({ bill: BILL, sales_return: RETURN, stock_entry: ENTRY }),
  },
  {
    from: 'batch_movements', rows: 'batch movements', column: 'voucher_line_id', kindColumn: 'voucher_type',
    to: withReversals({
      bill: { table: 'bill_items', what: 'a bill line' },
      sales_return: { table: 'sales_return_items', what: 'a return line' },
      stock_entry: { table: 'stock_entry_items', what: 'a stock entry line' },
    }),
  },
  {
    from: 'cash_movements', rows: 'drawer movements', column: 'source_id', kindColumn: 'source_type',
    to: {
      bill: BILL, bill_cancel: BILL, sales_return: RETURN,
      customer_receipt: PAYMENT, customer_refund: PAYMENT, supplier_payment: PAYMENT,
    },
    amount: 'x.amount',
  },
  {
    from: 'document_fulfilments', rows: 'order deliveries', column: 'target_id', kindColumn: 'target_kind',
    to: { document: { table: 'documents', what: 'an order or quotation' }, stock_entry: ENTRY },
  },
  {
    /* The one the schema review found first: a batch on a purchase line with no
       foreign key to that line, so an edited purchase can leave it on nothing. */
    from: 'stock_entry_batches', rows: 'batch numbers on purchases', column: 'item_id',
    to: { '': { table: 'stock_entry_items', what: 'a purchase line' } },
    also: 't.entry_id = x.entry_id',
    at: false,
  },
]

export async function pointsAtNothing(db: SqlDriver): Promise<Discrepancy[]> {
  const found: Discrepancy[] = []
  for (const link of LOOSE_LINKS) {
    for (const [kind, target] of Object.entries(link.to)) {
      /* raw: the table and column names come from LOOSE_LINKS above and never
         from data; the kind is bound. One query per (link, kind) keeps each
         NOT EXISTS on the target's primary key. */
      const rows = await db.query<{ n: number; ids: string | null; at: string | null; amount: number | null }>(
        `SELECT COUNT(*) AS n, GROUP_CONCAT(DISTINCT substr(x."${link.column}", 1, 8)) AS ids,
                ${link.at === false ? 'NULL' : 'MAX(x.created_at)'} AS at${link.amount ? `, COALESCE(SUM(${link.amount}), 0) AS amount` : ', NULL AS amount'}
           FROM "${link.from}" x
          WHERE x."${link.column}" IS NOT NULL
            ${link.kindColumn ? `AND x."${link.kindColumn}" = ?` : ''}
            AND NOT EXISTS (SELECT 1 FROM "${target.table}" t
                             WHERE t.id = ${target.idIn ? target.idIn(`x."${link.column}"`) : `x."${link.column}"`}${link.also ? ` AND ${link.also}` : ''})`,
        link.kindColumn ? [kind] : [],
      )
      const r = rows[0]
      if (!r || r.n === 0) continue
      const refs = (r.ids ?? '').split(',').filter(Boolean).slice(0, 6)
      found.push({
        key: `points_at_nothing:${link.from}:${link.column}:${kind}:${r.n}:${r.at ?? ''}`,
        kind: 'points_at_nothing',
        area: 'records',
        at: r.at,
        amount: link.amount && r.amount ? (r.amount as Money) : null,
        title: `${r.n} ${link.rows} point at ${target.what} that is not on this till`,
        detail: `${r.n} ${link.rows} name ${target.what} this till does not have`
          + `${refs.length ? ` (${refs.join(', ')}${r.n > refs.length ? ', …' : ''})` : ''}. `
          + 'Whatever is worked out from them is missing that document.',
        action: 'Press Catch up now on the Sync screen. A sync that stopped halfway leaves rows waiting for '
          + 'their document, and they clear when it finishes. If this is still here once every till agrees, '
          + 'send the shop’s data to support: the document may have been lost.',
        refs,
      })
    }
  }
  return found
}

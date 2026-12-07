import { applyUpgrades, type SqlDriver } from '@shopos/core'
import type { Loaded } from './load.js'
import { checkShop, type Section } from './check.js'

/**
 * Preflight: this build's update, run on a copy of one shop's books, before
 * that shop is sent the release.
 *
 * The release-pair test proves an update on books the tests made; this proves
 * it on the shop's own. Figures that mean the same in every version are read
 * from the copy at the schema the shop has, the copy is brought up to this
 * build's schema, and the same figures are read again: an update that changes
 * what a shop is owed, has in stock or has billed is red, whatever else it
 * does. Then every workbench check runs on the updated copy. A damaged file or
 * books that do not balance are red; the Problems page is reported and not
 * held against the update, because what is on it was there before
 * (roadmap Phase 1; `update-rollout.md`).
 *
 * The file given is never written to: `loadShop` works on a copy.
 */

/**
 * Everything compared before and after. A figure is null when the shop's schema
 * has no table or column for it yet -- a shop from before the ledger existed
 * has no ledger lines to compare -- and a null before is not compared.
 */
export interface Figures {
  billsIssued: number | null
  billsCancelled: number | null
  billedTotal: number | null
  ledgerLines: number | null
  ledgerDebit: number | null
  ledgerCredit: number | null
  stockQty: number | null
  paymentsTaken: number | null
  paymentsTotal: number | null
  items: number | null
  customers: number | null
  /** Each customer's balance in the books, by customer id; null with no ledger. */
  owed: Record<string, number> | null
}

export async function figures(db: SqlDriver): Promise<Figures> {
  // raw: what the schema has, so a shop from any release can be read.
  const columns = async (table: string) =>
    new Set((await db.query<{ name: string }>(`SELECT name FROM pragma_table_info(?)`, [table])).map((c) => c.name))
  const has = async (table: string, ...cols: string[]) => {
    const got = await columns(table)
    return got.size > 0 && cols.every((c) => got.has(c))
  }
  // raw: plain aggregates, the same query before and after.
  const one = async (sql: string) => (await db.get<Record<string, number | null>>(sql)) ?? {}
  const n = (v: number | null | undefined) => Number(v ?? 0)
  const live = async (table: string) => (await has(table, 'deleted_at')) ? ' WHERE deleted_at IS NULL' : ''

  const bills = await has('bills', 'docstatus', 'grand_total') ? await one(`SELECT
      SUM(CASE WHEN docstatus = 1 THEN 1 ELSE 0 END) AS issued,
      SUM(CASE WHEN docstatus = 2 THEN 1 ELSE 0 END) AS cancelled,
      COALESCE(SUM(CASE WHEN docstatus = 1 THEN grand_total ELSE 0 END), 0) AS total FROM bills`) : null
  const ledger = await has('gl_entries', 'debit', 'credit', 'party_type', 'party_id')
  const gl = ledger ? await one('SELECT COUNT(*) AS n, COALESCE(SUM(debit), 0) AS d, COALESCE(SUM(credit), 0) AS c FROM gl_entries') : null
  const stock = await has('stock_ledger', 'qty_change') ? await one('SELECT COALESCE(SUM(qty_change), 0) AS q FROM stock_ledger') : null
  const pay = await has('payment_entries', 'docstatus', 'amount')
    ? await one('SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS t FROM payment_entries WHERE docstatus = 1') : null
  const items = await has('products') ? await one(`SELECT COUNT(*) AS n FROM products${await live('products')}`) : null
  const customers = await has('customers') ? await one(`SELECT COUNT(*) AS n FROM customers${await live('customers')}`) : null
  let owed: Record<string, number> | null = null
  if (ledger) {
    owed = {}
    for (const r of await db.query<{ id: string; b: number }>(
      `SELECT party_id AS id, SUM(debit) - SUM(credit) AS b FROM gl_entries
        WHERE party_type = 'customer' AND party_id IS NOT NULL GROUP BY party_id`)) {
      if (r.b !== 0) owed[r.id] = r.b
    }
  }
  const of = (row: Record<string, number | null> | null, key: string) => row === null ? null : n(row[key])
  return {
    billsIssued: of(bills, 'issued'), billsCancelled: of(bills, 'cancelled'), billedTotal: of(bills, 'total'),
    ledgerLines: of(gl, 'n'), ledgerDebit: of(gl, 'd'), ledgerCredit: of(gl, 'c'),
    stockQty: of(stock, 'q'), paymentsTaken: of(pay, 'n'), paymentsTotal: of(pay, 't'),
    items: of(items, 'n'), customers: of(customers, 'n'), owed,
  }
}

const NAMES: Record<Exclude<keyof Figures, 'owed'>, string> = {
  billsIssued: 'issued bills', billsCancelled: 'cancelled bills', billedTotal: 'total billed (paise)',
  ledgerLines: 'ledger lines', ledgerDebit: 'ledger debits (paise)', ledgerCredit: 'ledger credits (paise)',
  stockQty: 'stock quantity (x10^4)', paymentsTaken: 'payments', paymentsTotal: 'payments total (paise)',
  items: 'items', customers: 'customers',
}

/** What the update changed, in words. Empty when nothing did. */
export function changedFigures(before: Figures, after: Figures): string[] {
  const out: string[] = []
  for (const [key, name] of Object.entries(NAMES) as [keyof typeof NAMES, string][]) {
    // Nothing to compare where the shop's schema had nowhere to keep it.
    if (before[key] !== null && before[key] !== after[key]) out.push(`${name}: ${before[key]} before, ${after[key]} after`)
  }
  const [was, now] = [before.owed, after.owed]
  if (was !== null) {
    const ids = new Set([...Object.keys(was), ...Object.keys(now ?? {})])
    const moved = [...ids].filter((id) => (was[id] ?? 0) !== (now?.[id] ?? 0))
    if (moved.length > 0) {
      out.push(`what ${moved.length} customer(s) owe changed, e.g. ${moved.slice(0, 3).map((id) =>
        `${id.slice(0, 8)}: ${was[id] ?? 0} before, ${now?.[id] ?? 0} after`).join('; ')}`)
    }
  }
  return out
}

/** Figures the shop's schema had no place for, so the update could not be checked against them. */
export function uncompared(before: Figures): string[] {
  return [
    ...(Object.entries(NAMES) as [keyof typeof NAMES, string][]).filter(([k]) => before[k] === null).map(([, name]) => name),
    ...(before.owed === null ? ['customer balances'] : []),
  ]
}

export interface Preflight {
  green: boolean
  schemaFrom: number
  schemaTo: number
  /** Why it is red, in words. Empty when green. */
  reasons: string[]
  before: Figures
  after: Figures
  sections: Section[]
}

/**
 * These sections are about whether the update is safe; the rest are reported
 * only. Cached figures are reported, not held: the weekly stock replay rebuilds
 * them, and the stock itself is compared directly above.
 */
const MUST_PASS = new Set(['Database', 'Books'])

export async function preflight(shop: Loaded): Promise<Preflight> {
  const before = await figures(shop.db)
  await shop.bringUp()
  /* What the app does on its first start after the update (`CoreProvider`):
     the books for history from before the ledger, customer codes, new screens
     for the shop's roles. The shop sees the result of both, so both are run. */
  await applyUpgrades(shop.db)
  const after = await figures(shop.db)
  const sections = await checkShop(shop.db)
  const reasons = [
    ...changedFigures(before, after).map((c) => `the update changed ${c}`),
    ...sections.filter((s) => MUST_PASS.has(s.title) && !s.ok).map((s) => `${s.title}: ${s.lines.join(' ')}`),
  ]
  return { green: reasons.length === 0, schemaFrom: shop.schemaFrom, schemaTo: shop.schemaTo, reasons, before, after, sections }
}

/** For a person: the verdict first, then why, then what else the checks found. */
export function renderPreflight(p: Preflight): string {
  const lines = [
    p.green ? `GREEN: this build's update keeps this shop's books as they were (schema ${p.schemaFrom} -> ${p.schemaTo}).`
      : `RED: do not send this shop the release yet (schema ${p.schemaFrom} -> ${p.schemaTo}).`,
    ...p.reasons.map((r) => `  - ${r}`),
    '',
    `  ${p.after.billsIssued} issued bills, ${p.after.ledgerLines} ledger lines, ${p.after.items} items, `
      + `${p.after.customers} customers, ${Object.keys(p.after.owed ?? {}).length} with a balance after the update.`,
  ]
  const skipped = uncompared(p.before)
  if (skipped.length > 0) {
    lines.push(`  Not compared, because schema ${p.schemaFrom} had nowhere to keep them: ${skipped.join(', ')}.`)
  }
  const other = p.sections.filter((s) => !MUST_PASS.has(s.title) && !s.ok)
  if (other.length > 0) {
    lines.push('', '  Also found, not held against the update (it was there before):')
    for (const s of other) lines.push(`    ${s.title}: ${s.lines.slice(0, 3).join('; ')}${s.lines.length > 3 ? '; ...' : ''}`)
  }
  return lines.join('\n')
}

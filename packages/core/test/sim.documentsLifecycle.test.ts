import { describe, it, expect } from 'vitest'
import { rupees, type Money } from '../src/money.js'
import { fromUnits, type Qty } from '../src/quantity.js'
import { createBill, saveDraft, submitBill, cancelBill, amendBill } from '../src/services/billing.js'
import { discardDraft, pruneEmptyDrafts, loadDraft } from '../src/services/drafts.js'
import { createReturn, submitReturn, cancelReturn } from '../src/services/returns.js'
import { recordPayment, cancelPayment, customerOutstanding, advanceCredit, recordOpeningBalance } from '../src/services/payments.js'
import { closeBooks } from '../src/services/books.js'
import { getOrOpenSession } from '../src/services/cash.js'
import { currentStock, recomputeStock } from '../src/services/stock.js'
import { findDiscrepancies } from '../src/services/discrepancies.js'
import { postMissingGl } from '../src/services/ledger.js'
import { createStockEntry, submitStockEntry, cancelStockEntry } from '../src/services/stockEntry.js'
import { amendStockEntry, saveStockEntryDraft, discardStockEntryDraft } from '../src/services/stockEntryEdit.js'
import { openCount, setCounted, submitCount, cancelCount } from '../src/services/stockCount.js'
import { planRemoval, removeProducts } from '../src/services/productRemoval.js'
import { archiveCustomer, restoreCustomer } from '../src/services/customers.js'
import { createDocument, submitDocument, cancelDocument, amendDocument } from '../src/services/documents.js'
import { documentToCart, quotationToSalesOrder, receivePurchaseOrder, closePurchaseOrderShort } from '../src/services/convert.js'
import { createSupplier } from '../src/services/suppliers.js'
import { freshDb, makeProduct, makeCustomer, type Fixture } from './helpers.js'
import { openMemoryDatabase } from '../src/db/node-driver.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * A simulation of create / edit / delete / cancel / undo across the shop's
 * documents, run forwards and backwards in every order.
 *
 * Every step is followed by `check`, which holds the whole shop to what it
 * must always be: submitted rows frozen, the ledgers append-only, stock equal
 * to what the standing documents add up to, every order's delivered figure
 * equal to what the standing bills took from it, the books balanced, nothing
 * unposted and nothing new on the problems page. Every refusal must carry a
 * code and leave every table exactly as it was.
 */

/* ------------------------------------------------------------ world --- */

const NOW = new Date('2026-06-20T10:00:00')
const EARLY = new Date('2026-06-10T10:00:00')

interface World {
  fx: Fixture
  db: Fixture['db']
  admin: string
  reg: string
  pen: string
  ink: string
  khata: string
  other: string
  supplier: string
  baseline: string[]
  /** Discrepancies a sequence causes on purpose -- selling short -- which are the problems page doing its job. */
  tolerated: RegExp[]
  frozen: Map<string, { ds: number; body: string }>
  ledger: Map<string, string>
  /** Model: what each standing bill took from each order line, by my own reckoning. */
  taken: Map<string, Map<string, number>>
  modelFulfilled: Map<string, number>
  billStatus: Map<string, number>
  log: string[]
}

interface Template { path: string; ids: Omit<World, 'fx' | 'db' | 'baseline' | 'tolerated' | 'frozen' | 'ledger' | 'taken' | 'modelFulfilled' | 'billStatus' | 'log'>; seed: Fixture['seed'] }
const templates = new Map<string, Promise<Template>>()

/** Built once per shape with the real migrations and services, then copied for every sequence: a migration run is half a second. */
async function buildTemplate(opts: { penStock: number; inkStock: number }): Promise<Template> {
  const fx = await freshDb()
  const db = fx.db
  const admin = fx.adminId
  const reg = fx.seed.registerId
  const pen = await makeProduct(db, { name: 'Pen', baseRate: rupees(100), taxRateBp: 0 })
  const ink = await makeProduct(db, { name: 'Ink', baseRate: rupees(59), taxRateBp: 1800 })
  const lines = [
    ...opts.penStock > 0 ? [{ productId: pen, qty: fromUnits(opts.penStock), unitCost: rupees(40) }] : [],
    ...opts.inkStock > 0 ? [{ productId: ink, qty: fromUnits(opts.inkStock), unitCost: rupees(20) }] : [],
  ]
  if (lines.length > 0) {
    const op = await createStockEntry(db, { entryType: 'opening', postingDate: '2026-06-01', lines, actorId: admin, now: new Date('2026-06-01T09:00:00') })
    if (!op.ok) throw new Error(op.code)
    const sub = await submitStockEntry(db, { entryId: op.entryId, actorId: admin, now: new Date('2026-06-01T09:00:00') })
    if (!sub.ok) throw new Error(sub.code)
  }
  const khata = await makeCustomer(db, 'Khata')
  const other = await makeCustomer(db, 'Other')
  const sup = await createSupplier(db, { name: 'Supplier', actorId: admin })
  if (!sup.ok) throw new Error(sup.code)
  await getOrOpenSession(db, { registerId: reg, userId: admin, now: EARLY })
  const path = join(tmpdir(), `sim-docs-${process.pid}-${opts.penStock}-${opts.inkStock}-${Date.now()}.db`)
  await db.execute(`VACUUM INTO '${path.replace(/'/g, "''")}'`)
  await db.close()
  return { path, seed: fx.seed, ids: { admin, reg, pen, ink, khata, other, supplier: sup.supplierId } }
}

async function cloneOf(path: string): Promise<Fixture['db']> {
  const db = openMemoryDatabase()
  await db.execute('PRAGMA foreign_keys = OFF')
  await db.execute(`ATTACH DATABASE '${path.replace(/'/g, "''")}' AS t`)
  const objects = await db.query<{ type: string; name: string; sql: string | null }>(
    `SELECT type, name, sql FROM t.sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END, rowid`)
  for (const o of objects.filter((x) => x.type === 'table')) {
    await db.execute(o.sql!)
    const c = (await db.query<{ name: string; hidden: number }>(`PRAGMA t.table_xinfo("${o.name}")`)).filter((x) => x.hidden === 0).map((x) => `"${x.name}"`)
    await db.execute(`INSERT INTO main."${o.name}" (${c.join(', ')}) SELECT ${c.join(', ')} FROM t."${o.name}"`)
  }
  const seq = await db.query<{ n: number }>(`SELECT count(*) AS n FROM t.sqlite_master WHERE name = 'sqlite_sequence'`)
  if (seq[0]!.n > 0) await db.execute('INSERT INTO main.sqlite_sequence SELECT * FROM t.sqlite_sequence')
  for (const o of objects.filter((x) => x.type !== 'table')) await db.execute(o.sql!)
  const [uv] = await db.query<{ user_version: number }>('PRAGMA t.user_version')
  await db.execute(`PRAGMA user_version = ${uv!.user_version}`)
  await db.execute('DETACH DATABASE t')
  await db.execute('PRAGMA foreign_keys = ON')
  return db
}

async function world(opts: { penStock?: number; inkStock?: number } = {}): Promise<World> {
  const shape = { penStock: opts.penStock ?? 50, inkStock: opts.inkStock ?? 50 }
  const key = `${shape.penStock}/${shape.inkStock}`
  if (!templates.has(key)) templates.set(key, buildTemplate(shape))
  const tpl = await templates.get(key)!
  const db = await cloneOf(tpl.path)
  const fx: Fixture = { db, seed: tpl.seed, adminId: tpl.ids.admin }
  const w: World = {
    fx, db, ...tpl.ids,
    baseline: [], tolerated: [], frozen: new Map(), ledger: new Map(), taken: new Map(), modelFulfilled: new Map(),
    billStatus: new Map(), log: [],
  }
  w.baseline = (await findDiscrepancies(db)).map((d) => `${d.kind}: ${d.detail}`)
  await check(w, 'setup')
  return w
}

/* ------------------------------------------------------------ checks --- */

const FROZEN: { table: string; cols: string }[] = [
  { table: 'bills', cols: 'doc_no, posting_date, customer_id, subtotal, discount, taxable_total, tax_total, round_off, grand_total, paid_total, credit_total, amended_from, converted_from, register_id' },
  { table: 'sales_returns', cols: 'doc_no, bill_id, posting_date, refund_total, tax_reversed, refund_method, refund_cash, points_restored, points_removed, credit_note_id' },
  { table: 'stock_entries', cols: 'doc_no, entry_type, posting_date, supplier_id, amended_from, round_off, invoice_total' },
  { table: 'documents', cols: 'doc_no, kind, posting_date, customer_id, supplier_id, grand_total, converted_from, amended_from' },
  { table: 'payment_entries', cols: 'doc_no, party_type, customer_id, posting_date, method, amount, direction' },
  { table: 'stock_counts', cols: 'doc_no, posting_date, entry_id' },
]
/** Lines of a submitted parent, frozen except for the running figures named. */
const CHILDREN: { table: string; parent: string; fk: string; except: string[] }[] = [
  { table: 'bill_items', parent: 'bills', fk: 'bill_id', except: ['returned_qty'] },
  { table: 'bill_payments', parent: 'bills', fk: 'bill_id', except: [] },
  { table: 'sales_return_items', parent: 'sales_returns', fk: 'return_id', except: [] },
  { table: 'stock_entry_items', parent: 'stock_entries', fk: 'entry_id', except: [] },
  { table: 'document_items', parent: 'documents', fk: 'document_id', except: ['fulfilled_qty'] },
  { table: 'stock_count_items', parent: 'stock_counts', fk: 'count_id', except: [] },
]

const cols = new Map<string, string[]>()
async function columnsOf(db: World['db'], table: string): Promise<string[]> {
  if (!cols.has(table)) cols.set(table, (await db.query<{ name: string }>(`PRAGMA table_info(${table})`)).map((c) => c.name))
  return cols.get(table)!
}

async function check(w: World, label: string): Promise<void> {
  const db = w.db
  const at = (what: string) => `${label}: ${what}\n  log: ${w.log.join(' | ')}`

  // 1. Submitted and cancelled rows: frozen; a cancelled one never comes back.
  const seen = new Set<string>()
  for (const f of FROZEN) {
    const rows = await db.query<{ id: string; docstatus: number; body: string }>(
      `SELECT id, docstatus, json_array(${f.cols}) AS body FROM ${f.table} WHERE docstatus IN (1, 2)`)
    for (const r of rows) {
      const key = `${f.table}:${r.id}`
      seen.add(key)
      const prev = w.frozen.get(key)
      if (prev) {
        expect(r.body, at(`${key} frozen columns changed`)).toBe(prev.body)
        if (prev.ds === 2) expect(r.docstatus, at(`${key} came back from cancelled`)).toBe(2)
      }
      w.frozen.set(key, { ds: r.docstatus, body: r.body })
    }
  }
  for (const c of CHILDREN) {
    const all = await columnsOf(db, c.table)
    const keep = all.filter((x) => !c.except.includes(x))
    const rows = await db.query<{ id: string; body: string }>(
      `SELECT ch.rowid AS id, json_array(${keep.map((k) => `ch.${k}`).join(', ')}) AS body
         FROM ${c.table} ch JOIN ${c.parent} p ON p.id = ch.${c.fk} WHERE p.docstatus IN (1, 2)`)
    for (const r of rows) {
      const key = `${c.table}:${r.id}`
      seen.add(key)
      const prev = w.frozen.get(key)
      if (prev) expect(r.body, at(`${key} line of a submitted document changed`)).toBe(prev.body)
      w.frozen.set(key, { ds: 1, body: r.body })
    }
  }
  for (const key of w.frozen.keys()) expect(seen.has(key), at(`${key} vanished`)).toBe(true)

  // 2. The ledgers are append-only.
  for (const t of ['gl_entries', 'stock_ledger']) {
    const c = await columnsOf(db, t)
    const rows = await db.query<{ id: string; body: string }>(`SELECT id, json_array(${c.join(', ')}) AS body FROM ${t}`)
    const ids = new Set(rows.map((r) => r.id))
    for (const r of rows) {
      const k = `${t}:${r.id}`
      const prev = w.ledger.get(k)
      if (prev !== undefined) expect(r.body, at(`${k} ledger row rewritten`)).toBe(prev)
      w.ledger.set(k, r.body)
    }
    for (const k of w.ledger.keys()) if (k.startsWith(`${t}:`) && !k.startsWith('cancelled-doc:')) expect(ids.has(k.slice(t.length + 1)), at(`${k} ledger row deleted`)).toBe(true)
  }

  // 3. Stock: the cache agrees with the ledger, and the ledger with the standing documents.
  expect(await recomputeStock(db), at('stock cache drift')).toEqual([])
  for (const p of [w.pen, w.ink]) {
    const [m] = await db.query<{ q: number }>(`
      SELECT COALESCE((SELECT SUM(i.qty) FROM stock_entry_items i JOIN stock_entries e ON e.id = i.entry_id AND e.docstatus = 1 WHERE i.product_id = ?), 0)
           + COALESCE((SELECT SUM(i.base_qty) FROM sales_return_items i JOIN sales_returns r ON r.id = i.return_id AND r.docstatus = 1 WHERE i.product_id = ?), 0)
           - COALESCE((SELECT SUM(i.base_qty) FROM bill_items i JOIN bills b ON b.id = i.bill_id AND b.docstatus = 1 WHERE i.product_id = ?), 0) AS q`, [p, p, p])
    expect(await currentStock(db, p), at(`on hand of ${p === w.pen ? 'pen' : 'ink'}`)).toBe(m!.q)
  }

  // 4. Orders: each line's figure is what standing bills took plus conversions,
  //    and what standing bills took is what my own model says they took.
  const drift = await db.query<{ id: string; stored: number; derived: number }>(`
    SELECT di.id, di.fulfilled_qty AS stored,
      COALESCE((SELECT SUM(bf.qty) FROM bill_fulfilments bf JOIN bills b ON b.id = bf.bill_id AND b.docstatus = 1 WHERE bf.document_item_id = di.id), 0)
    + COALESCE((SELECT SUM(df.qty) FROM document_fulfilments df WHERE df.document_item_id = di.id), 0) AS derived
      FROM document_items di`)
  for (const d of drift) expect(d.stored, at(`order line ${d.id} fulfilled vs records`)).toBe(d.derived)
  await advanceOrderModel(w)
  // A cancelled order is never delivered against afterwards: what it had when cancelled can only go down.
  const cancelledDocs = await db.query<{ id: string; f: number }>(
    'SELECT d.id, COALESCE(SUM(i.fulfilled_qty), 0) AS f FROM documents d JOIN document_items i ON i.document_id = d.id WHERE d.docstatus = 2 GROUP BY d.id')
  for (const d of cancelledDocs) {
    const k = `cancelled-doc:${d.id}`
    const was = w.ledger.get(k)
    if (was !== undefined) expect(d.f, at(`cancelled order ${d.id} delivered against after it was cancelled`)).toBeLessThanOrEqual(Number(was))
    else w.ledger.set(k, String(d.f))
  }
  for (const d of drift) {
    const [conv] = await db.query<{ q: number }>('SELECT COALESCE(SUM(qty), 0) AS q FROM document_fulfilments WHERE document_item_id = ?', [d.id])
    expect(d.stored, at(`order line ${d.id} vs model`)).toBe((w.modelFulfilled.get(d.id) ?? 0) + conv!.q)
  }

  // 5. Books.
  const [gl] = await db.query<{ d: number; c: number }>('SELECT COALESCE(SUM(debit),0) AS d, COALESCE(SUM(credit),0) AS c FROM gl_entries')
  expect(gl!.d, at('debits = credits')).toBe(gl!.c)
  expect((await postMissingGl(db)).posted, at('nothing unposted')).toBe(0)
  const found = (await findDiscrepancies(db)).map((d) => `${d.kind}: ${d.detail}`).filter((d) => !w.baseline.includes(d) && !w.tolerated.some((t) => t.test(d)))
  expect(found, at(`new discrepancies ${JSON.stringify(found)}`)).toEqual([])

  // 6. Each customer's ledger balance is what they owe less what the shop holds for them.
  for (const who of [w.khata, w.other]) {
    const [party] = await db.query<{ bal: number }>(
      `SELECT COALESCE(SUM(debit) - SUM(credit), 0) AS bal FROM gl_entries WHERE party_type = 'customer' AND party_id = ?`, [who])
    const owes = await customerOutstanding(db, who)
    const held = (await advanceCredit(db, who)).amount
    expect(party!.bal, at(`customer account (owes ${owes}, held ${held})`)).toBe(owes - held)
  }

  // 7. A bill and its corrections: never two of the chain standing at once.
  const chains = await db.query<{ root: string; n: number }>(`
    WITH RECURSIVE chain(id, root) AS (
      SELECT id, id FROM bills WHERE amended_from IS NULL
      UNION ALL SELECT b.id, chain.root FROM bills b JOIN chain ON b.amended_from = chain.id)
    SELECT root, SUM(CASE WHEN b.docstatus = 1 THEN 1 ELSE 0 END) AS n FROM chain JOIN bills b ON b.id = chain.id GROUP BY root`)
  for (const c of chains) expect(c.n, at(`bill chain ${c.root} has ${c.n} standing`)).toBeLessThanOrEqual(1)
}

/** Moves the order model on by what changed since the last check: cancellations first, then issues. */
async function advanceOrderModel(w: World): Promise<void> {
  const bills = await w.db.query<{ id: string; docstatus: number; converted_from: string | null }>(
    'SELECT id, docstatus, converted_from FROM bills WHERE docstatus IN (1, 2) ORDER BY rowid')
  for (const b of bills) {
    const was = w.billStatus.get(b.id)
    if (was === 1 && b.docstatus === 2) {
      for (const [item, q] of w.taken.get(b.id) ?? []) w.modelFulfilled.set(item, (w.modelFulfilled.get(item) ?? 0) - q)
    }
  }
  for (const b of bills) {
    const was = w.billStatus.get(b.id)
    if (was === undefined && b.converted_from) {
      const took = new Map<string, number>()
      const sold = await w.db.query<{ product_id: string; q: number }>(
        'SELECT product_id, SUM(base_qty) AS q FROM bill_items WHERE bill_id = ? GROUP BY product_id', [b.id])
      const lines = await w.db.query<{ id: string; product_id: string; qty: number }>(
        'SELECT id, product_id, qty FROM document_items WHERE document_id = ? ORDER BY idx', [b.converted_from])
      for (const s of sold) {
        let left = s.q
        for (const l of lines) {
          if (left <= 0 || l.product_id !== s.product_id) continue
          const [conv] = await w.db.query<{ q: number }>('SELECT COALESCE(SUM(qty), 0) AS q FROM document_fulfilments WHERE document_item_id = ?', [l.id])
          const rem = l.qty - (w.modelFulfilled.get(l.id) ?? 0) - conv!.q
          const t = Math.min(left, rem)
          if (t <= 0) continue
          took.set(l.id, (took.get(l.id) ?? 0) + t)
          w.modelFulfilled.set(l.id, (w.modelFulfilled.get(l.id) ?? 0) + t)
          left -= t
        }
      }
      w.taken.set(b.id, took)
      if (b.docstatus === 2) {
        // Issued and cancelled within one step: nothing stands.
        for (const [item, q] of took) w.modelFulfilled.set(item, (w.modelFulfilled.get(item) ?? 0) - q)
      }
    }
    w.billStatus.set(b.id, b.docstatus)
  }
}

/** Every row of every table that matters, for "a refusal changed nothing". */
async function dump(db: World['db']): Promise<string> {
  const tables = await db.query<{ name: string }>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('audit_log', 'change_feed') ORDER BY name`)
  const parts: string[] = []
  for (const t of tables) {
    const rows = await db.query(`SELECT * FROM "${t.name}" ORDER BY rowid`).catch(() => db.query(`SELECT * FROM "${t.name}"`))
    parts.push(`${t.name}:${JSON.stringify(rows)}`)
  }
  return parts.join('\n')
}

/* Every service answers its own union; the simulation reads only `ok`, `code` and an id, so they are taken loosely. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Outcome = any

/** Runs one operation; a refusal (or a throw) must change nothing at all. Then checks the shop. */
async function step(w: World, label: string, fn: () => Promise<unknown>): Promise<Outcome> {
  const before = await dump(w.db)
  let out: Outcome
  try {
    out = await fn()
  } catch (err) {
    out = { ok: false, code: `THROW:${(err as Error).name}:${(err as Error).message.slice(0, 60)}` }
  }
  w.log.push(`${label}=${out.ok ? 'ok' : out.code}`)
  if (!out.ok) {
    expect(typeof out.code === 'string' && out.code.length > 0, `${label}: refusal without a code`).toBe(true)
    const after = await dump(w.db)
    if (after !== before) {
      const a = after.split('\n'); const b = before.split('\n')
      const diff = a.filter((x, i) => x !== b[i]).map((x) => x.slice(0, 300))
      expect.soft(diff, `${label}: refused (${out.code}) but changed: ${w.log.join(' | ')}`).toEqual([])
    }
  }
  await check(w, label)
  return out
}

/* ------------------------------------------------------------ actions --- */

async function sell(w: World, units: number, how: 'cash' | 'credit' = 'credit', customerId: string | null = null, product?: string): Promise<Outcome & { billId?: string }> {
  const draft = await createBill(w.db, {
    registerId: w.reg, ...(customerId ?? (how === 'credit' ? w.khata : null) ? { customerId: customerId ?? w.khata } : {}),
    lines: [{ productId: product ?? w.pen, qty: fromUnits(units) }], actorId: w.admin, now: NOW,
  })
  if (!draft.ok) return draft
  const done = await submitBill(w.db, { billId: draft.billId, payments: [{ method: how, amount: draft.grandTotal }], actorId: w.admin, now: NOW })
  return done.ok ? { ...done, billId: draft.billId } : done
}

/** Opens a correction of `billId` and sets it to `units` pens, as the counter does: what loadDraft gives back goes in again. */
async function openCorrection(w: World, billId: string, units: number | null): Promise<Outcome & { billId?: string }> {
  const opened = await amendBill(w.db, { billId, actorId: w.admin, now: NOW })
  if (!opened.ok || units === null) return opened
  const d = await loadDraft(w.db, opened.billId)
  const saved = await saveDraft(w.db, {
    billId: opened.billId, registerId: w.reg, customerId: d!.customerId, convertedFrom: d!.fromOrder?.id ?? null,
    lines: d!.lines.map((l) => ({ productId: l.productId, saleUnit: l.saleUnit, qty: fromUnits(units),
      resolved: { rate: l.rate, source: l.priceSource, sourceId: l.priceSourceId, includesTax: l.rateIncludesTax }, discount: 0 as Money })),
    actorId: w.admin, now: NOW,
  })
  return saved
}

async function payDraft(w: World, billId: string, how: 'credit' | 'cash' = 'credit', fudge = 0): Promise<Outcome> {
  const [b] = await w.db.query<{ grand_total: number; customer_id: string | null }>('SELECT grand_total, customer_id FROM bills WHERE id = ?', [billId])
  const method = how === 'credit' && !b!.customer_id ? 'cash' : how
  return submitBill(w.db, { billId, payments: [{ method, amount: (b!.grand_total + fudge) as Money }], actorId: w.admin, now: NOW })
}

async function standingReturns(w: World, billId: string): Promise<string[]> {
  return (await w.db.query<{ id: string }>('SELECT id FROM sales_returns WHERE bill_id = ? AND docstatus = 1 ORDER BY rowid', [billId])).map((r) => r.id)
}

async function returnOne(w: World, billId: string): Promise<Outcome> {
  const [item] = await w.db.query<{ id: string }>('SELECT id FROM bill_items WHERE bill_id = ? ORDER BY idx', [billId])
  if (!item) return { ok: false, code: 'NO_ITEM' }
  const ret = await createReturn(w.db, { billId, lines: [{ billItemId: item.id, qty: fromUnits(1) }], refundMethod: 'cash', actorId: w.admin, now: NOW })
  if (!ret.ok) return ret
  return submitReturn(w.db, { returnId: ret.returnId, actorId: w.admin, now: NOW })
}

async function statusOf(w: World, table: string, id: string): Promise<number | null> {
  const [r] = await w.db.query<{ docstatus: number }>(`SELECT docstatus FROM ${table} WHERE id = ?`, [id])
  return r?.docstatus ?? null
}

function permutations<T>(xs: T[]): T[][] {
  if (xs.length <= 1) return [xs]
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]))
}

function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** At most `n` of `xs`, spread evenly and the same every run: the full set is too slow for one file's minute. */
function sample<T>(xs: T[], n: number): T[] {
  // SIM_FULL=1 runs every sequence built (about four times as many).
  if (process.env['SIM_FULL'] === '1' || xs.length <= n) return xs
  return Array.from({ length: n }, (_, i) => xs[Math.floor((i * xs.length) / n)]!)
}

const stats: Record<string, number> = {}
const count = (family: string, n = 1) => { stats[family] = (stats[family] ?? 0) + n }

/* ------------------------------------------------------- runner ------- */

/** Failures by signature, so one bug seen in forty sequences reads as one. */
const failures = new Map<string, { n: number; example: string }>()
async function runSeq(family: string, name: string, body: (w: World) => Promise<void>, shape?: { penStock?: number; inkStock?: number }): Promise<void> {
  const w = await world(shape)
  try {
    await body(w)
    count(family)
  } catch (err) {
    const msg = (err as Error).message
    const sig = `${family}: ${msg.split('\n')[0]!.replace(/[0-9a-f]{8,}/g, '#').replace(/\d+/g, 'N').slice(0, 160)}`
    const f = failures.get(sig) ?? { n: 0, example: `${name}\n${msg.slice(0, 1500)}` }
    f.n += 1
    failures.set(sig, f)
  } finally {
    await w.db.close()
  }
}
/** Bugs already pinned below as `it.fails`: seen in a family, reported, and not failed on twice. */
const KNOWN: { re: RegExp; bug: string }[] = [
  { re: /bill chain .* has N standing/, bug: 'BUG 1: a bill whose correction was corrected can be corrected again' },
  { re: /cancelled order .* delivered against after it was cancelled/, bug: 'BUG 2: a correction delivers against a cancelled order' },
  { re: /paid_twice: .*\(Khata\) had ₹N\.N on account/, bug: 'BUG 3: an opening balance paid in two parts reads as paid twice' },
]
function reportFailures(family: string): void {
  for (const [k, v] of failures) {
    const known = KNOWN.find((b) => k.startsWith(`${family}:`) && b.re.test(k))
    if (known) { console.log(`KNOWN x${v.n} ${known.bug} -- ${k}`); failures.delete(k) }
  }
  const mine = [...failures].filter(([k]) => k.startsWith(`${family}:`))
  for (const [k, v] of mine) console.log(`FAIL x${v.n} ${k}\n${v.example}\n`)
  expect(mine.map(([k]) => k)).toEqual([])
}

/* ------------------------------------------------- family: one bill --- */

type BillOp = 'R' | 'CR' | 'P' | 'CP' | 'C' | 'E' | 'X' | 'D'

/**
 * One bill, sold on credit, and a chain of operations on whichever of it and
 * its corrections is the latest. Each operation's answer is predicted from the
 * rules before it is run.
 */
async function billSequence(w: World, ops: BillOp[]): Promise<void> {
  const first = await step(w, 'sell3', () => sell(w, 3, 'credit', w.khata))
  expect(first.ok).toBe(true)
  const chain = [first.billId!]
  const payments: string[] = []
  for (const op of ops) {
    const head = chain[chain.length - 1]!
    const ds = await statusOf(w, 'bills', head)
    const rets = await standingReturns(w, head)
    const [alloc] = await w.db.query<{ n: number }>(`SELECT count(*) AS n FROM payment_allocations a JOIN payment_entries p ON p.id = a.payment_id AND p.docstatus = 1 WHERE a.bill_id = ?`, [head])
    const [item] = await w.db.query<{ left: number }>('SELECT qty - returned_qty AS left FROM bill_items WHERE bill_id = ?', [head])
    const ctx = () => w.log.join(' | ')
    switch (op) {
      case 'R': {
        const r = await step(w, 'return1', () => returnOne(w, head))
        const want = ds !== 1 ? 'BILL_NOT_SUBMITTED' : item!.left <= 0 ? 'EXCEEDS_RETURNABLE' : 'ok'
        expect(r.ok ? 'ok' : r.code, ctx()).toBe(want)
        break
      }
      case 'CR': {
        if (rets.length === 0) { w.log.push('CR=skip'); break }
        const r = await step(w, 'cancelReturn', () => cancelReturn(w.db, { returnId: rets[rets.length - 1]!, actorId: w.admin, now: NOW }))
        expect(r.ok, ctx()).toBe(true)
        break
      }
      case 'P': {
        const r = await step(w, 'pay100', () => recordPayment(w.db, { customerId: w.khata, amount: rupees(100), method: 'cash', actorId: w.admin, now: NOW }))
        expect(r.ok, ctx()).toBe(true)
        if (r.ok) payments.push((r as { paymentId: string }).paymentId)
        break
      }
      case 'CP': {
        const live: string[] = []
        for (const id of payments) if (await statusOf(w, 'payment_entries', id) === 1) live.push(id)
        if (live.length === 0) { w.log.push('CP=skip'); break }
        const r = await step(w, 'cancelPayment', () => cancelPayment(w.db, { paymentId: live[live.length - 1]!, actorId: w.admin, now: NOW }))
        expect(r.ok, ctx()).toBe(true)
        break
      }
      case 'C': {
        const r = await step(w, 'cancelBill', () => cancelBill(w.db, { billId: head, actorId: w.admin, now: NOW }))
        const want = ds !== 1 ? 'THROW' : rets.length > 0 ? 'HAS_RETURNS' : alloc!.n > 0 ? 'HAS_PAYMENTS' : 'ok'
        expect(r.ok ? 'ok' : r.code!.startsWith('THROW') ? 'THROW' : r.code, ctx()).toBe(want)
        break
      }
      case 'E': case 'X': case 'D': {
        const want = ds === 1 && rets.length > 0 ? 'HAS_RETURNS' : 'ok'
        const opened = await step(w, `amend(${op})`, () => openCorrection(w, head, 2))
        expect(opened.ok ? 'ok' : opened.code, ctx()).toBe(want)
        if (!opened.ok) break
        if (op === 'E') {
          const paid = await step(w, 'payCorrection', () => payDraft(w, opened.billId!))
          expect(paid.ok ? 'ok' : paid.code, ctx()).toBe('ok')
          chain.push(opened.billId!)
          expect(await statusOf(w, 'bills', head), 'the original is cancelled').toBe(2)
        } else {
          if (op === 'X') {
            const paid = await step(w, 'payCorrectionWrong', () => payDraft(w, opened.billId!, 'credit', 100))
            expect(paid.ok ? 'ok' : paid.code, ctx()).toBe('PAYMENT_MISMATCH')
            expect(await statusOf(w, 'bills', head), 'the original stands').toBe(ds)
          }
          const gone = await step(w, 'discardCorrection', () => discardDraft(w.db, { billId: opened.billId!, actorId: w.admin }))
          expect(gone.ok, ctx()).toBe(true)
        }
        break
      }
    }
  }
}

describe('family: one bill, every order of return / payment / cancel / edit', () => {
  it('exhaustive permutations and random walks', async () => {
    const sets: BillOp[][] = [
      ['R', 'CR', 'C', 'E'], ['P', 'CP', 'C', 'E'], ['R', 'E', 'C', 'X'], ['P', 'E', 'D', 'C'],
    ]
    const seqs: BillOp[][] = []
    for (const set of sets) seqs.push(...permutations(set))
    const seen = new Set<string>()
    for (const p of permutations<BillOp>(['E', 'E', 'C', 'R', 'CR'])) {
      const k = p.join(','); if (!seen.has(k)) { seen.add(k); seqs.push(p) }
    }
    const r = rng(7)
    const all: BillOp[] = ['R', 'CR', 'P', 'CP', 'C', 'E', 'X', 'D']
    for (let i = 0; i < 40; i++) seqs.push(Array.from({ length: 7 }, () => all[Math.floor(r() * all.length)]!))
    const run = sample(seqs, 50)
    for (const ops of run) await runSeq('bill', ops.join(','), (w) => billSequence(w, ops))
    console.log('bill sequences', stats['bill'], 'of', run.length, 'sampled from', seqs.length)
    reportFailures('bill')
  }, 120_000)
})

/* ------------------------------------------------- family: drafts ----- */

type DraftOp = 'save' | 'empty' | 'discard' | 'prune' | 'submit'

/** A draft at the counter -- an ordinary one, or a correction -- and every order of saving, emptying, discarding, pruning and paying. */
async function draftSequence(w: World, kind: 'plain' | 'correction', ops: DraftOp[]): Promise<void> {
  let original: string | null = null
  let id: string
  if (kind === 'plain') {
    const d = await step(w, 'create', () => createBill(w.db, { registerId: w.reg, customerId: w.khata, lines: [{ productId: w.pen, qty: fromUnits(1) }], actorId: w.admin, now: NOW }))
    expect(d.ok).toBe(true)
    id = (d as { billId: string }).billId
  } else {
    const s = await step(w, 'sell', () => sell(w, 2, 'credit', w.khata))
    original = s.billId!
    const d = await step(w, 'amend', () => amendBill(w.db, { billId: original!, actorId: w.admin, now: NOW }))
    expect(d.ok).toBe(true)
    id = (d as { billId: string }).billId
  }
  const ctx = () => w.log.join(' | ')
  for (const op of ops) {
    const ds = await statusOf(w, 'bills', id)
    const lines = { productId: w.pen, qty: fromUnits(2) }
    switch (op) {
      case 'save': case 'empty': {
        const r = await step(w, op, () => saveDraft(w.db, { billId: id, registerId: w.reg, customerId: w.khata, lines: op === 'save' ? [lines] : [], actorId: w.admin, now: NOW }))
        expect(r.ok ? 'ok' : r.code, ctx()).toBe(ds !== 0 ? 'NOT_A_DRAFT' : op === 'save' ? 'ok' : 'NO_LINES')
        break
      }
      case 'discard': {
        const r = await step(w, op, () => discardDraft(w.db, { billId: id, actorId: w.admin }))
        expect(r.ok ? 'ok' : r.code, ctx()).toBe(ds === 1 ? 'NOT_A_DRAFT' : 'ok')
        if (ds === 0) expect(await statusOf(w, 'bills', id), ctx()).toBe(null)
        break
      }
      case 'prune': {
        const r = await step(w, op, async () => ({ ok: true, n: await pruneEmptyDrafts(w.db, w.reg) }))
        expect(r.n, ctx()).toBe(0)
        expect(await statusOf(w, 'bills', id), ctx()).toBe(ds)
        break
      }
      case 'submit': {
        const r = await step(w, op, () => payDraft(w, id))
        expect(r.ok ? 'ok' : (r.code!.startsWith('THROW') ? 'THROW' : r.code), ctx()).toBe(ds === 0 ? 'ok' : 'THROW')
        if (ds === 0 && original) expect(await statusOf(w, 'bills', original), ctx()).toBe(2)
        break
      }
    }
  }
  // A correction discarded leaves the original free to be corrected again; a correction paid leaves it corrected.
  if (original) {
    const after = await statusOf(w, 'bills', id)
    const again = await step(w, 'amendAgain', () => amendBill(w.db, { billId: original!, actorId: w.admin, now: NOW }))
    expect(again.ok ? 'ok' : again.code, ctx()).toBe(after === null ? 'ok' : after === 0 ? 'BEING_CORRECTED' : 'ALREADY_CORRECTED')
  }
}

describe('family: drafts at the counter', () => {
  it('every order of save / empty / discard / prune / submit, plain and as a correction', async () => {
    const seqs: { kind: 'plain' | 'correction'; ops: DraftOp[] }[] = []
    for (const kind of ['plain', 'correction'] as const) {
      for (const p of permutations<DraftOp>(['save', 'discard', 'prune', 'submit'])) seqs.push({ kind, ops: p })
      for (const p of permutations<DraftOp>(['empty', 'save', 'submit'])) seqs.push({ kind, ops: p })
    }
    const run = sample(seqs, 20)
    for (const s of run) await runSeq('drafts', `${s.kind}:${s.ops.join(',')}`, (w) => draftSequence(w, s.kind, s.ops))
    console.log('draft sequences', stats['drafts'], 'of', run.length, 'sampled from', seqs.length)
    reportFailures('drafts')
  }, 120_000)
})

/* ------------------------------------------------- family: orders ----- */

type OrderOp = 'B2' | 'B3' | 'CB' | 'E1' | 'EC' | 'CO' | 'AO'

async function makeOrder(w: World, units: number, kind: 'sales_order' | 'quotation' = 'sales_order'): Promise<string> {
  const made = await createDocument(w.db, { kind, registerId: w.reg, customerId: w.khata, lines: [{ productId: w.pen, qty: fromUnits(units) }], actorId: w.admin, now: NOW })
  if (!made.ok) throw new Error(made.code)
  const sub = await submitDocument(w.db, { documentId: made.documentId, actorId: w.admin, now: NOW })
  if (!sub.ok) throw new Error(sub.code)
  return made.documentId
}

/** What the counter does with an order: load it, ring `units` of it up, take the money on credit. */
async function billFromOrder(w: World, orderId: string, units: number): Promise<Outcome & { billId?: string }> {
  const loaded = await documentToCart(w.db, { documentId: orderId, on: '2026-06-20' })
  if (!loaded.ok) return loaded
  const draft = await createBill(w.db, {
    registerId: w.reg, customerId: loaded.customerId, convertedFrom: loaded.documentId,
    lines: loaded.lines.map((l) => ({ productId: l.productId, saleUnit: l.saleUnit, qty: fromUnits(units),
      resolved: { rate: l.rate, source: 'order_rate' as const, sourceId: loaded.documentId, includesTax: l.includesTax } })),
    actorId: w.admin, now: NOW,
  })
  if (!draft.ok) return draft
  const done = await submitBill(w.db, { billId: draft.billId, payments: [{ method: 'credit', amount: draft.grandTotal }], actorId: w.admin, now: NOW })
  return done.ok ? { ...done, billId: draft.billId } : done
}

async function orderSequence(w: World, ops: OrderOp[], fromQuote: boolean): Promise<void> {
  let order: string
  if (fromQuote) {
    const q = await makeOrder(w, 5, 'quotation')
    const so = await step(w, 'quoteToOrder', () => quotationToSalesOrder(w.db, { quotationId: q, actorId: w.admin, now: NOW }))
    expect(so.ok).toBe(true)
    order = (so as { documentId: string }).documentId
    // A converted order is a draft, as any document is until it is issued.
    expect((await step(w, 'issueOrder', () => submitDocument(w.db, { documentId: order, actorId: w.admin, now: NOW }))).ok).toBe(true)
    const cq = await step(w, 'cancelQuote', () => cancelDocument(w.db, { documentId: q, reason: 'x', actorId: w.admin, now: NOW }))
    expect(cq.ok ? 'ok' : cq.code).toBe('FULLY_FULFILLED')
  } else {
    order = await makeOrder(w, 5)
    await check(w, 'order')
  }
  const ctx = () => w.log.join(' | ')
  const orderBills = async () => w.db.query<{ id: string; docstatus: number }>(
    `SELECT id, docstatus FROM bills WHERE converted_from IS NOT NULL AND docstatus IN (1, 2) ORDER BY rowid`)
  for (const op of ops) {
    const [doc] = await w.db.query<{ docstatus: number; started: number; left: number }>(
      `SELECT d.docstatus, (SELECT COUNT(*) FROM document_items i WHERE i.document_id = d.id AND i.fulfilled_qty > 0) AS started,
              (SELECT COALESCE(SUM(qty - fulfilled_qty), 0) FROM document_items i WHERE i.document_id = d.id) AS left
         FROM documents d WHERE d.id = ?`, [order])
    const bills = await orderBills()
    switch (op) {
      case 'B2': case 'B3': {
        const r = await step(w, op, () => billFromOrder(w, order, op === 'B2' ? 2 : 3))
        expect(r.ok ? 'ok' : r.code, ctx()).toBe(doc!.docstatus === 2 ? 'CANCELLED' : doc!.left <= 0 ? 'NOTHING_LEFT' : 'ok')
        break
      }
      case 'CB': {
        const live = bills.filter((b) => b.docstatus === 1)
        if (live.length === 0) { w.log.push('CB=skip'); break }
        const r = await step(w, op, () => cancelBill(w.db, { billId: live[live.length - 1]!.id, actorId: w.admin, now: NOW }))
        expect(r.ok, ctx()).toBe(true)
        break
      }
      case 'E1': case 'EC': {
        let target: string | undefined
        if (op === 'E1') target = bills.filter((b) => b.docstatus === 1).pop()?.id
        else {
          /* A cancelled bill whose whole chain of corrections has nothing
             standing or open: an earlier link of a chain that ends in a
             standing bill is refused (ALREADY_CORRECTED), since 30 Nov. */
          for (const b of bills.filter((x) => x.docstatus === 2).reverse()) {
            const [c] = await w.db.query<{ n: number }>(
              `WITH RECURSIVE up(id, parent) AS (
                 SELECT id, amended_from FROM bills WHERE id = ?
                 UNION ALL SELECT b.id, b.amended_from FROM bills b JOIN up ON b.id = up.parent),
               down(id) AS (SELECT id FROM up WHERE parent IS NULL
                 UNION ALL SELECT b.id FROM bills b JOIN down ON b.amended_from = down.id)
               SELECT count(*) AS n FROM bills b JOIN down ON down.id = b.id WHERE b.docstatus <> 2`, [b.id])
            if (c!.n === 0) { target = b.id; break }
          }
        }
        if (!target) { w.log.push(`${op}=skip`); break }
        const opened = await step(w, `${op}:amend`, () => openCorrection(w, target!, 1))
        expect(opened.ok ? 'ok' : opened.code, ctx()).toBe('ok')
        const d = await loadDraft(w.db, opened.billId!)
        // It carries its order while the order stands, and not once it is cancelled.
        const [src] = await w.db.query<{ docstatus: number | null }>(
          `SELECT d.docstatus FROM bills b LEFT JOIN documents d ON d.id = b.converted_from WHERE b.id = ?`, [target])
        if (src!.docstatus === 1) expect(d!.fromOrder, `${ctx()}: the correction carries its order`).not.toBe(null)
        else expect(d!.fromOrder, `${ctx()}: a cancelled order is left behind`).toBe(null)
        const paid = await step(w, `${op}:pay`, () => payDraft(w, opened.billId!))
        expect(paid.ok ? 'ok' : paid.code, ctx()).toBe('ok')
        break
      }
      case 'CO': {
        const r = await step(w, op, () => cancelDocument(w.db, { documentId: order, reason: 'x', actorId: w.admin, now: NOW }))
        const want = doc!.docstatus === 2 ? 'ALREADY_CANCELLED' : doc!.started > 0 ? (doc!.left <= 0 ? 'FULLY_FULFILLED' : 'PARTLY_FULFILLED') : 'ok'
        expect(r.ok ? 'ok' : r.code, ctx()).toBe(want)
        break
      }
      case 'AO': {
        const r = await step(w, op, () => amendDocument(w.db, { documentId: order, registerId: w.reg, customerId: w.khata, lines: [{ productId: w.pen, qty: fromUnits(6) }], actorId: w.admin, now: NOW }))
        const want = doc!.docstatus !== 1 ? 'NOT_ISSUED' : doc!.started > 0 ? (doc!.left <= 0 ? 'FULLY_FULFILLED' : 'PARTLY_FULFILLED') : 'ok'
        expect(r.ok ? 'ok' : r.code, ctx()).toBe(want)
        if (r.ok) order = (r as { documentId: string }).documentId
        break
      }
    }
  }
}

describe('family: orders and quotations into bills, cancelled and edited', () => {
  it('every order of bill / cancel bill / edit bill / edit a cancelled bill / cancel order / amend order', async () => {
    const sets: OrderOp[][] = [
      ['B2', 'CB', 'CO', 'AO'], ['B2', 'E1', 'CB', 'EC'], ['B3', 'B2', 'CB', 'E1'], ['B2', 'CB', 'EC', 'CO'], ['B3', 'E1', 'B3', 'CB'],
    ]
    const seqs: { ops: OrderOp[]; q: boolean }[] = []
    for (const s of sets) for (const p of permutations(s)) seqs.push({ ops: p, q: false })
    const r = rng(11)
    const all: OrderOp[] = ['B2', 'B3', 'CB', 'E1', 'EC', 'CO', 'AO']
    for (let i = 0; i < 24; i++) seqs.push({ ops: Array.from({ length: 7 }, () => all[Math.floor(r() * all.length)]!), q: i % 2 === 0 })
    const run = sample(seqs, 40)
    for (const s of run) await runSeq('orders', `${s.q ? 'quote:' : ''}${s.ops.join(',')}`, (w) => orderSequence(w, s.ops, s.q))
    console.log('order sequences', stats['orders'], 'of', run.length, 'sampled from', seqs.length)
    reportFailures('orders')
  }, 120_000)
})

/* ------------------------------------------- family: purchase orders --- */

type PoOp = 'R4' | 'CS' | 'CO' | 'AO' | 'AR'

async function poSequence(w: World, ops: PoOp[]): Promise<void> {
  const made = await createDocument(w.db, { kind: 'purchase_order', registerId: w.reg, supplierId: w.supplier, lines: [{ productId: w.pen, qty: fromUnits(10), rateOverride: rupees(40), rateIncludesTax: false }], actorId: w.admin, now: NOW })
  if (!made.ok) throw new Error(made.code)
  let po = made.documentId
  await step(w, 'submitPO', () => submitDocument(w.db, { documentId: po, actorId: w.admin, now: NOW }))
  const receipts: string[] = []
  const ctx = () => w.log.join(' | ')
  for (const op of ops) {
    const [doc] = await w.db.query<{ docstatus: number; got: number; left: number; item: string }>(
      `SELECT d.docstatus, (SELECT COALESCE(SUM(fulfilled_qty), 0) FROM document_items i WHERE i.document_id = d.id) AS got,
              (SELECT COALESCE(SUM(qty - fulfilled_qty), 0) FROM document_items i WHERE i.document_id = d.id) AS left,
              (SELECT id FROM document_items i WHERE i.document_id = d.id) AS item
         FROM documents d WHERE d.id = ?`, [po])
    switch (op) {
      case 'R4': {
        const qty = Math.min(fromUnits(4), Math.max(doc!.left, fromUnits(1))) as Qty
        const r = await step(w, op, () => receivePurchaseOrder(w.db, { purchaseOrderId: po, lines: [{ itemId: doc!.item, qty }], actorId: w.admin, now: NOW }))
        expect(r.ok ? 'ok' : r.code, ctx()).toBe(doc!.docstatus === 2 ? 'CANCELLED' : doc!.left <= 0 ? 'NOTHING_LEFT' : 'ok')
        if (r.ok) receipts.push((r as { stockEntryId: string }).stockEntryId)
        break
      }
      case 'CS': {
        const r = await step(w, op, () => closePurchaseOrderShort(w.db, { purchaseOrderId: po, reason: 'short', actorId: w.admin, now: NOW }))
        expect(r.ok ? 'ok' : r.code, ctx()).toBe(doc!.docstatus === 2 ? 'CANCELLED' : doc!.left <= 0 ? 'NOTHING_LEFT' : doc!.got === 0 ? 'NOTHING_RECEIVED' : 'ok')
        break
      }
      case 'CO': {
        const r = await step(w, op, () => cancelDocument(w.db, { documentId: po, reason: 'x', actorId: w.admin, now: NOW }))
        expect(r.ok ? 'ok' : r.code, ctx()).toBe(doc!.docstatus === 2 ? 'ALREADY_CANCELLED' : doc!.got > 0 ? (doc!.left <= 0 ? 'FULLY_FULFILLED' : 'PARTLY_FULFILLED') : 'ok')
        break
      }
      case 'AO': {
        const r = await step(w, op, () => amendDocument(w.db, { documentId: po, registerId: w.reg, supplierId: w.supplier, lines: [{ productId: w.pen, qty: fromUnits(12), rateOverride: rupees(40), rateIncludesTax: false }], actorId: w.admin, now: NOW }))
        expect(r.ok ? 'ok' : r.code, ctx()).toBe(doc!.docstatus !== 1 ? 'NOT_ISSUED' : doc!.got > 0 ? (doc!.left <= 0 ? 'FULLY_FULFILLED' : 'PARTLY_FULFILLED') : 'ok')
        if (r.ok) po = (r as { documentId: string }).documentId
        break
      }
      case 'AR': {
        if (receipts.length === 0) { w.log.push('AR=skip'); break }
        const r = await step(w, op, () => amendStockEntry(w.db, { entryId: receipts[0]!, entryType: 'purchase', supplierId: w.supplier, lines: [{ productId: w.pen, qty: fromUnits(1), unitCost: rupees(40) }], actorId: w.admin, now: NOW }))
        expect(r.ok ? 'ok' : r.code, ctx()).toBe('FROM_AN_ORDER')
        break
      }
    }
  }
}

describe('family: purchase orders, received, closed short, cancelled and corrected', () => {
  it('every order of receive / close short / cancel / amend / correct a receipt', async () => {
    const seqs: PoOp[][] = []
    const seen = new Set<string>()
    for (const set of [['R4', 'CS', 'CO', 'AO'], ['R4', 'R4', 'CS', 'AR'], ['R4', 'AO', 'CO', 'R4'], ['AO', 'R4', 'R4', 'R4']] as PoOp[][]) {
      for (const p of permutations(set)) { const k = p.join(','); if (!seen.has(k)) { seen.add(k); seqs.push(p) } }
    }
    const run = sample(seqs, 20)
    for (const ops of run) await runSeq('po', ops.join(','), (w) => poSequence(w, ops))
    console.log('po sequences', stats['po'], 'of', run.length, 'sampled from', seqs.length)
    reportFailures('po')
  }, 120_000)
})

/* ------------------------------------------- family: stock entries ---- */

type SeOp = 'S6' | 'CS' | 'A4' | 'A12' | 'C' | 'D' | 'DS'

const arguable: Record<string, number> = {}
const note = (k: string) => { arguable[k] = (arguable[k] ?? 0) + 1 }

async function entrySequence(w: World, ops: SeOp[]): Promise<void> {
  // Selling short is allowed (policy `warn`) and the problems page says so: that is it working.
  w.tolerated.push(/^sold_below_zero: /)
  const purchase = (n: number) => ({ entryType: 'purchase' as const, supplierId: w.supplier, lines: [{ productId: w.ink, qty: fromUnits(n), unitCost: rupees(20) }], actorId: w.admin, now: NOW })
  const made = await step(w, 'createPurchase', () => createStockEntry(w.db, purchase(10)))
  let head = (made as { entryId: string }).entryId
  await step(w, 'submitPurchase', () => submitStockEntry(w.db, { entryId: head, actorId: w.admin, now: NOW }))
  const sales: string[] = []
  const ctx = () => w.log.join(' | ')
  for (const op of ops) {
    const ds = await statusOf(w, 'stock_entries', head)
    const onHand = await currentStock(w.db, w.ink)
    const [hq] = await w.db.query<{ q: number }>('SELECT COALESCE(SUM(qty), 0) AS q FROM stock_entry_items WHERE entry_id = ?', [head])
    switch (op) {
      case 'S6': {
        const r = await step(w, op, () => sell(w, 6, 'cash', null, w.ink))
        expect(r.ok ? 'ok' : r.code, ctx()).toBe('ok')
        sales.push(r.billId!)
        break
      }
      case 'CS': {
        let target: string | undefined
        for (const id of [...sales].reverse()) if (await statusOf(w, 'bills', id) === 1) { target = id; break }
        if (!target) { w.log.push('CS=skip'); break }
        const r = await step(w, op, () => cancelBill(w.db, { billId: target!, actorId: w.admin, now: NOW }))
        expect(r.ok, ctx()).toBe(true)
        break
      }
      case 'A4': case 'A12': {
        const n = op === 'A4' ? 4 : 12
        const r = await step(w, op, () => amendStockEntry(w.db, { entryId: head, ...purchase(n) }))
        const after = onHand - hq!.q + fromUnits(n)
        const want = ds !== 1 ? 'NOT_POSTED' : after < 0 && after < onHand ? 'WOULD_GO_NEGATIVE' : 'ok'
        expect(r.ok ? 'ok' : r.code, ctx()).toBe(want)
        if (r.ok) head = (r as { entryId: string }).entryId
        break
      }
      case 'C': {
        const r = await step(w, op, () => cancelStockEntry(w.db, { entryId: head, actorId: w.admin, now: NOW }))
        expect(r.ok ? 'ok' : r.code!.startsWith('THROW') ? 'THROW' : r.code, ctx()).toBe(ds === 1 ? 'ok' : 'THROW')
        if (r.ok && await currentStock(w.db, w.ink) < 0 && onHand >= 0) note('cancelStockEntry takes the shelf below zero (amendStockEntry refuses the same)')
        break
      }
      case 'D': {
        const a = await step(w, 'draftSave', () => saveStockEntryDraft(w.db, purchase(3)))
        expect(a.ok, ctx()).toBe(true)
        const b = await step(w, 'draftResave', () => saveStockEntryDraft(w.db, { ...purchase(5), draftId: (a as { entryId: string }).entryId }))
        expect(b.ok, ctx()).toBe(true)
        const stale = await step(w, 'draftResaveStale', () => saveStockEntryDraft(w.db, { ...purchase(7), draftId: (a as { entryId: string }).entryId }))
        expect(stale.ok ? 'ok' : stale.code, ctx()).toBe('NOT_A_DRAFT')
        const gone = await step(w, 'draftDiscard', () => discardStockEntryDraft(w.db, { entryId: (b as { entryId: string }).entryId, actorId: w.admin }))
        expect(gone.ok, ctx()).toBe(true)
        const twice = await step(w, 'draftDiscardTwice', () => discardStockEntryDraft(w.db, { entryId: (b as { entryId: string }).entryId, actorId: w.admin }))
        expect(twice.ok ? 'ok' : twice.code, ctx()).toBe('NOT_A_DRAFT')
        break
      }
      case 'DS': {
        const a = await step(w, 'draftSave', () => saveStockEntryDraft(w.db, purchase(3)))
        const id = (a as { entryId: string }).entryId
        const sub = await step(w, 'draftSubmit', () => submitStockEntry(w.db, { entryId: id, actorId: w.admin, now: NOW }))
        expect(sub.ok, ctx()).toBe(true)
        const late = await step(w, 'discardPosted', () => discardStockEntryDraft(w.db, { entryId: id, actorId: w.admin }))
        expect(late.ok ? 'ok' : late.code, ctx()).toBe('NOT_A_DRAFT')
        break
      }
    }
  }
}

describe('family: stock entries posted, sold from, corrected and cancelled', () => {
  it('every order of sell / unsell / correct down / correct up / cancel / drafts', async () => {
    const seqs: SeOp[][] = []
    for (const set of [['S6', 'A4', 'C', 'CS'], ['S6', 'A12', 'A4', 'C'], ['D', 'DS', 'A4', 'S6'], ['S6', 'S6', 'A4', 'CS']] as SeOp[][]) {
      const seen = new Set<string>()
      for (const p of permutations(set)) { const k = p.join(','); if (!seen.has(k)) { seen.add(k); seqs.push(p) } }
    }
    const run = sample(seqs, 24)
    for (const ops of run) await runSeq('entries', ops.join(','), (w) => entrySequence(w, ops), { inkStock: 0 })
    console.log('stock entry sequences', stats['entries'], 'of', run.length, 'sampled from', seqs.length, JSON.stringify(arguable))
    reportFailures('entries')
  }, 120_000)
})

/* ------------------------------------------------ family: stock counts --- */

type CountOp = 'O' | 'K' | 'S' | 'U' | 'X' | 'A'

async function countSequence(w: World, ops: CountOp[]): Promise<void> {
  const ctx = () => w.log.join(' | ')
  const sheets: string[] = []
  for (const op of ops) {
    const [open] = await w.db.query<{ id: string; counted: number }>(
      `SELECT c.id, (SELECT COUNT(*) FROM stock_count_items i WHERE i.count_id = c.id AND i.counted_qty IS NOT NULL) AS counted
         FROM stock_counts c WHERE c.docstatus = 0 AND c.deleted_at IS NULL`)
    switch (op) {
      case 'O': {
        const r = await step(w, op, () => openCount(w.db, { scope: { kind: 'chosen', productIds: [w.pen] }, actorId: w.admin, now: NOW }))
        expect(r.ok ? 'ok' : r.code, ctx()).toBe(open ? 'ALREADY_OPEN' : 'ok')
        if (r.ok) sheets.push((r as { countId: string }).countId)
        break
      }
      case 'K': {
        if (!open) { w.log.push('K=skip'); break }
        await step(w, op, async () => { await setCounted(w.db, { countId: open.id, productId: w.pen, countedQty: fromUnits(45) }); return { ok: true } })
        break
      }
      case 'S': {
        const r = await step(w, op, () => sell(w, 3, 'cash', null))
        expect(r.ok, ctx()).toBe(true)
        break
      }
      case 'U': {
        if (!open) { w.log.push('U=skip'); break }
        const [line] = await w.db.query<{ expected_qty: number }>('SELECT expected_qty FROM stock_count_items WHERE count_id = ?', [open.id])
        const before = await currentStock(w.db, w.pen)
        const r = await step(w, op, () => submitCount(w.db, { countId: open.id, actorId: w.admin, now: NOW }))
        expect(r.ok ? 'ok' : r.code, ctx()).toBe(open.counted === 0 ? 'NOTHING_COUNTED' : 'ok')
        // The count posts the difference from what the sheet expected, not a reset to the number counted.
        if (r.ok) expect(await currentStock(w.db, w.pen) - before, ctx()).toBe(fromUnits(45) - line!.expected_qty)
        break
      }
      case 'X': {
        const live: string[] = []
        for (const id of sheets) {
          const [c] = await w.db.query<{ docstatus: number; deleted_at: string | null }>('SELECT docstatus, deleted_at FROM stock_counts WHERE id = ?', [id])
          if (c!.docstatus !== 2 && c!.deleted_at === null) live.push(id)
        }
        if (live.length === 0) { w.log.push('X=skip'); break }
        const r = await step(w, op, () => cancelCount(w.db, { countId: live[live.length - 1]!, actorId: w.admin, now: NOW }))
        expect(r.ok, ctx()).toBe(true)
        break
      }
      case 'A': {
        const [done] = await w.db.query<{ entry_id: string }>('SELECT entry_id FROM stock_counts WHERE docstatus = 1 AND entry_id IS NOT NULL ORDER BY rowid DESC')
        if (!done) { w.log.push('A=skip'); break }
        const r = await step(w, op, () => amendStockEntry(w.db, { entryId: done.entry_id, entryType: 'adjustment', lines: [{ productId: w.pen, qty: fromUnits(-1) }], actorId: w.admin, now: NOW }))
        expect(r.ok ? 'ok' : r.code, ctx()).toBe('FROM_A_COUNT')
        break
      }
    }
  }
}

describe('family: stock counts opened, counted, posted and undone', () => {
  it('every order of open / count / sell / submit / cancel / correct its entry', async () => {
    const seqs: CountOp[][] = []
    for (const set of [['O', 'K', 'U', 'X'], ['O', 'S', 'K', 'U'], ['O', 'K', 'U', 'A'], ['O', 'K', 'X', 'U'], ['O', 'O', 'K', 'U']] as CountOp[][]) {
      const seen = new Set<string>()
      for (const p of permutations(set)) { const k = p.join(','); if (!seen.has(k)) { seen.add(k); seqs.push(p) } }
    }
    const run = sample(seqs, 24)
    for (const ops of run) await runSeq('counts', ops.join(','), (w) => countSequence(w, ops))
    console.log('count sequences', stats['counts'], 'of', run.length, 'sampled from', seqs.length)
    reportFailures('counts')
  }, 120_000)
})

/* ---------------------------------------------- family: product removal --- */

type RmOp = 'DR' | 'RM' | 'SB' | 'AM' | 'RT' | 'PD'

async function removalSequence(w: World, ops: RmOp[]): Promise<void> {
  w.tolerated.push(/^sold_below_zero: /)
  const clip = await makeProduct(w.db, { name: 'Clip', baseRate: rupees(10), taxRateBp: 0, barcode: 'CLIP-1' })
  await check(w, 'clip')
  const ctx = () => w.log.join(' | ')
  let draft: string | null = null
  const sales: string[] = []
  for (const op of ops) {
    const [p] = await w.db.query<{ is_active: number; deleted_at: string | null }>('SELECT is_active, deleted_at FROM products WHERE id = ?', [clip])
    const deleted = p!.deleted_at !== null
    switch (op) {
      case 'DR': {
        const r = await step(w, op, () => createBill(w.db, { registerId: w.reg, lines: [{ productId: clip, qty: fromUnits(1) }], actorId: w.admin, now: NOW }))
        expect(r.ok ? 'ok' : r.code, ctx()).toBe(deleted ? 'UNKNOWN_PRODUCT' : 'ok')
        if (r.ok) draft = (r as { billId: string }).billId
        break
      }
      case 'PD': {
        if (!draft || await statusOf(w, 'bills', draft) !== 0) { w.log.push('PD=skip'); break }
        const r = await step(w, op, () => payDraft(w, draft!, 'cash'))
        expect(r.ok ? 'ok' : r.code, ctx()).toBe('ok')
        if (r.ok) sales.push(draft)
        break
      }
      case 'RM': {
        const [h] = await w.db.query<{ n: number }>(`SELECT
          (SELECT COUNT(*) FROM bill_items WHERE product_id = ?1) + (SELECT COUNT(*) FROM stock_ledger WHERE product_id = ?1) AS n`.replace(/\?1/g, '?'), [clip, clip])
        const plan = await planRemoval(w.db, [clip])
        const r = await step(w, op, async () => ({ ok: true, ...(await removeProducts(w.db, { actorId: w.admin }, [clip])) }))
        const want = deleted ? { deleted: 0, retired: 0, kept: 0 } : h!.n > 0
          ? (p!.is_active === 1 ? { deleted: 0, retired: 1, kept: 0 } : { deleted: 0, retired: 0, kept: 1 })
          : { deleted: 1, retired: 0, kept: 0 }
        expect({ deleted: r.deleted, retired: r.retired, kept: r.kept }, ctx()).toEqual(want)
        expect(plan.delete + plan.retire + plan.keep, ctx()).toBe(deleted ? 0 : 1)
        if (want.deleted === 1) {
          const [bc] = await w.db.query<{ n: number }>('SELECT COUNT(*) AS n FROM product_barcodes WHERE product_id = ? AND deleted_at IS NULL', [clip])
          expect(bc!.n, `${ctx()}: a deleted item keeps no live barcode`).toBe(0)
        }
        break
      }
      case 'SB': {
        const r = await step(w, op, () => sell(w, 2, 'cash', null, clip))
        expect(r.ok ? 'ok' : r.code, ctx()).toBe(deleted ? 'UNKNOWN_PRODUCT' : 'ok')
        if (r.ok) sales.push(r.billId!)
        break
      }
      case 'AM': {
        let target: string | undefined
        for (const id of [...sales].reverse()) if (await statusOf(w, 'bills', id) === 1) { target = id; break }
        if (!target) { w.log.push('AM=skip'); break }
        const hasReturns = (await standingReturns(w, target)).length > 0
        const opened = await step(w, 'AM:amend', () => openCorrection(w, target!, 1))
        expect(opened.ok ? 'ok' : opened.code, `${ctx()}: a bill of an item out of use can still be corrected`).toBe(hasReturns ? 'HAS_RETURNS' : 'ok')
        if (!opened.ok) break
        const paid = await step(w, 'AM:pay', () => payDraft(w, opened.billId!, 'cash'))
        expect(paid.ok ? 'ok' : paid.code, ctx()).toBe('ok')
        sales.push(opened.billId!)
        break
      }
      case 'RT': {
        let target: string | undefined
        for (const id of [...sales].reverse()) if (await statusOf(w, 'bills', id) === 1) { target = id; break }
        if (!target) { w.log.push('RT=skip'); break }
        const r = await step(w, op, () => returnOne(w, target!))
        expect(r.ok ? 'ok' : r.code, `${ctx()}: an item out of use can still be taken back`).toBe('ok')
        break
      }
    }
  }
}

describe('family: removing an item, with and without history, around its bills', () => {
  it('every order of draft / remove / sell / correct / return / pay a held draft', async () => {
    const seqs: RmOp[][] = []
    for (const set of [['DR', 'RM', 'SB', 'AM'], ['SB', 'RM', 'RT', 'AM'], ['RM', 'DR', 'PD', 'RM'], ['DR', 'RM', 'PD', 'RT']] as RmOp[][]) {
      const seen = new Set<string>()
      for (const p of permutations(set)) { const k = p.join(','); if (!seen.has(k)) { seen.add(k); seqs.push(p) } }
    }
    const run = sample(seqs, 24)
    for (const ops of run) await runSeq('removal', ops.join(','), (w) => removalSequence(w, ops))
    console.log('removal sequences', stats['removal'], 'of', run.length, 'sampled from', seqs.length)
    reportFailures('removal')
  }, 120_000)
})

/* ------------------------------------------- family: customers archived --- */

type CuOp = 'SC' | 'P' | 'AR' | 'RS' | 'MV' | 'OB' | 'CP'

async function customerSequence(w: World, ops: CuOp[]): Promise<void> {
  const ctx = () => w.log.join(' | ')
  const payments: string[] = []
  for (const op of ops) {
    const owes = await customerOutstanding(w.db, w.khata)
    const held = (await advanceCredit(w.db, w.khata)).amount
    switch (op) {
      case 'SC': {
        const r = await step(w, op, () => sell(w, 2, 'credit', w.khata))
        if (!r.ok) note(`selling on credit to an archived customer: ${r.code}`)
        break
      }
      case 'P': {
        const r = await step(w, op, () => recordPayment(w.db, { customerId: w.khata, amount: rupees(100), method: 'cash', actorId: w.admin, now: NOW }))
        expect(r.ok, ctx()).toBe(true)
        if (r.ok) payments.push((r as { paymentId: string }).paymentId)
        break
      }
      case 'CP': {
        const live: string[] = []
        for (const id of payments) if (await statusOf(w, 'payment_entries', id) === 1) live.push(id)
        if (live.length === 0) { w.log.push('CP=skip'); break }
        const r = await step(w, op, () => cancelPayment(w.db, { paymentId: live[live.length - 1]!, actorId: w.admin, now: NOW }))
        expect(r.ok, ctx()).toBe(true)
        break
      }
      case 'AR': {
        const r = await step(w, op, () => archiveCustomer(w.db, { actorId: w.admin }, w.khata))
        // Archive's own sum of what is owed against the account's.
        // Archive's own sum of what is owed, and (since 30 Nov) what is held, against the account's.
        expect(r.ok ? 'ok' : r.code, `${ctx()}: archive vs customerOutstanding ${owes}`)
          .toBe(owes > 0 ? 'OWES_MONEY' : held > 0 ? 'HOLDS_ADVANCE' : 'ok')
        break
      }
      case 'RS': {
        await step(w, op, async () => { await restoreCustomer(w.db, { actorId: w.admin }, w.khata); return { ok: true } })
        break
      }
      case 'MV': {
        const [b] = await w.db.query<{ id: string }>(`SELECT id FROM bills WHERE customer_id = ? AND docstatus = 1 AND kind <> 'opening' ORDER BY rowid DESC`, [w.khata])
        if (!b) { w.log.push('MV=skip'); break }
        const opened = await step(w, 'MV:amend', () => amendBill(w.db, { billId: b.id, actorId: w.admin, now: NOW }))
        if (!opened.ok) { w.log.push(`MV=${opened.code}`); break }
        const d = await loadDraft(w.db, (opened as { billId: string }).billId)
        const saved = await step(w, 'MV:move', () => saveDraft(w.db, { billId: d!.billId, registerId: w.reg, customerId: w.other,
          lines: d!.lines.map((l) => ({ productId: l.productId, qty: l.qty, resolved: { rate: l.rate, source: l.priceSource, sourceId: l.priceSourceId, includesTax: l.rateIncludesTax } })), actorId: w.admin, now: NOW }))
        expect(saved.ok, ctx()).toBe(true)
        const paid = await step(w, 'MV:pay', () => payDraft(w, d!.billId))
        expect(paid.ok ? 'ok' : paid.code, ctx()).toBe('ok')
        break
      }
      case 'OB': {
        const r = await step(w, op, () => recordOpeningBalance(w.db, { customerId: w.khata, amount: rupees(300), registerId: w.reg, actorId: w.admin, now: NOW }))
        expect(r.ok ? 'ok' : r.code, ctx()).toMatch(/^(ok|ALREADY_SET)$/)
        break
      }
    }
  }
}

describe('family: a customer archived while owing, paying, moving bills', () => {
  it('archive agrees with the account in every order', async () => {
    const seqs: CuOp[][] = []
    for (const set of [['SC', 'P', 'AR', 'MV'], ['OB', 'AR', 'P', 'AR'], ['SC', 'AR', 'CP', 'P'], ['OB', 'P', 'P', 'AR']] as CuOp[][]) {
      const seen = new Set<string>()
      for (const p of permutations(set)) { const k = p.join(','); if (!seen.has(k)) { seen.add(k); seqs.push(p) } }
    }
    const r = rng(5)
    const all: CuOp[] = ['SC', 'P', 'AR', 'RS', 'MV', 'OB', 'CP']
    for (let i = 0; i < 16; i++) seqs.push([...Array.from({ length: 6 }, () => all[Math.floor(r() * all.length)]!), 'AR'])
    const run = sample(seqs, 24)
    for (const ops of run) await runSeq('customers', ops.join(','), (w) => customerSequence(w, ops))
    console.log('customer sequences', stats['customers'], 'of', run.length, 'sampled from', seqs.length, JSON.stringify(arguable))
    reportFailures('customers')
  }, 120_000)
})

/* ------------------------------------------------ family: books closed --- */

async function booksSequence(w: World, order: ('close' | 'ops' | 'reopen')[], shuffle: number): Promise<void> {
  const ctx = () => w.log.join(' | ')
  // Everything below is dated 10 June; the books close through the 15th, today is the 20th.
  const sellAt = async (units: number, how: 'cash' | 'credit', at: Date) => {
    const d = await createBill(w.db, { registerId: w.reg, ...(how === 'credit' ? { customerId: w.khata } : {}), lines: [{ productId: w.pen, qty: fromUnits(units) }], actorId: w.admin, now: at })
    if (!d.ok) throw new Error(d.code)
    const s = await submitBill(w.db, { billId: d.billId, payments: [{ method: how, amount: d.grandTotal }], actorId: w.admin, now: at })
    if (!s.ok) throw new Error(s.code)
    return d.billId
  }
  const toCancel = await sellAt(1, 'cash', EARLY)
  const toAmend = await sellAt(1, 'cash', EARLY)
  const withReturn = await sellAt(2, 'cash', EARLY)
  const [item] = await w.db.query<{ id: string }>('SELECT id FROM bill_items WHERE bill_id = ?', [withReturn])
  const ret = await createReturn(w.db, { billId: withReturn, lines: [{ billItemId: item!.id, qty: fromUnits(1) }], refundMethod: 'cash', actorId: w.admin, now: EARLY })
  if (!ret.ok) throw new Error(ret.code)
  await submitReturn(w.db, { returnId: ret.returnId, actorId: w.admin, now: EARLY })
  await sellAt(3, 'credit', EARLY)
  const pay = await recordPayment(w.db, { customerId: w.khata, amount: rupees(100), method: 'cash', actorId: w.admin, now: EARLY })
  if (!pay.ok) throw new Error(pay.code)
  const se = await createStockEntry(w.db, { entryType: 'purchase', postingDate: '2026-06-10', lines: [{ productId: w.pen, qty: fromUnits(5), unitCost: rupees(40) }], actorId: w.admin, now: EARLY })
  if (!se.ok) throw new Error(se.code)
  await submitStockEntry(w.db, { entryId: se.entryId, actorId: w.admin, now: EARLY })
  const se2 = await createStockEntry(w.db, { entryType: 'purchase', postingDate: '2026-06-10', lines: [{ productId: w.pen, qty: fromUnits(5), unitCost: rupees(40) }], actorId: w.admin, now: EARLY })
  if (!se2.ok) throw new Error(se2.code)
  await submitStockEntry(w.db, { entryId: se2.entryId, actorId: w.admin, now: EARLY })
  const cnt = await openCount(w.db, { scope: { kind: 'chosen', productIds: [w.ink] }, actorId: w.admin, now: EARLY })
  if (!cnt.ok) throw new Error(cnt.code)
  await setCounted(w.db, { countId: cnt.countId, productId: w.ink, countedQty: fromUnits(48) })
  await submitCount(w.db, { countId: cnt.countId, actorId: w.admin, now: EARLY })
  const heldOpen = await sellAt(1, 'cash', EARLY)
  const held = await amendBill(w.db, { billId: heldOpen, actorId: w.admin, now: EARLY })
  if (!held.ok) throw new Error(held.code)
  const today = await sellAt(1, 'cash', NOW)
  const todayEdit = await sellAt(1, 'cash', NOW)
  await check(w, 'setup')

  type BookOp = { name: string; bound: boolean; run: () => Promise<Outcome> }
  const bookOps: BookOp[] = [
    { name: 'cancelBill', bound: true, run: () => cancelBill(w.db, { billId: toCancel, actorId: w.admin, now: NOW }) },
    { name: 'amendBill', bound: true, run: () => amendBill(w.db, { billId: toAmend, actorId: w.admin, now: NOW }) },
    { name: 'cancelReturn', bound: true, run: () => cancelReturn(w.db, { returnId: ret.returnId, actorId: w.admin, now: NOW }) },
    { name: 'cancelPayment', bound: true, run: () => cancelPayment(w.db, { paymentId: pay.paymentId, actorId: w.admin, now: NOW }) },
    { name: 'cancelStockEntry', bound: true, run: () => cancelStockEntry(w.db, { entryId: se.entryId, actorId: w.admin, now: NOW }) },
    { name: 'amendStockEntry', bound: true, run: () => amendStockEntry(w.db, { entryId: se2.entryId, entryType: 'purchase', lines: [{ productId: w.pen, qty: fromUnits(4), unitCost: rupees(40) }], actorId: w.admin, now: NOW }) },
    { name: 'cancelCount', bound: true, run: () => cancelCount(w.db, { countId: cnt.countId, actorId: w.admin, now: NOW }) },
    { name: 'payHeldCorrection', bound: true, run: () => payDraft(w, held.billId, 'cash') },
    { name: 'backdateTodaysCorrection', bound: true, run: async () => {
      const o = await amendBill(w.db, { billId: todayEdit, actorId: w.admin, now: NOW })
      if (!o.ok) return o
      const saved = await saveDraft(w.db, { billId: o.billId, registerId: w.reg, lines: [{ productId: w.pen, qty: fromUnits(1) }], postingDate: '2026-06-12', actorId: w.admin, now: NOW })
      // The draft itself is not the refusal's to undo: it is thrown away, so "refused" leaves nothing.
      if (!saved.ok) await discardDraft(w.db, { billId: o.billId, actorId: w.admin })
      return saved
    } },
    { name: 'cancelTodaysBill', bound: false, run: () => cancelBill(w.db, { billId: today, actorId: w.admin, now: NOW }) },
  ]
  const r = rng(shuffle)
  const ops = shuffle === 0 ? bookOps : [...bookOps].sort(() => r() - 0.5)
  let closed = false
  for (const phase of order) {
    if (phase === 'close') {
      const c = await step(w, 'close', () => closeBooks(w.db, { through: '2026-06-15', actorId: w.admin, now: NOW }))
      expect(c.ok, ctx()).toBe(true)
      closed = true
    } else if (phase === 'reopen') {
      const c = await step(w, 'reopen', () => closeBooks(w.db, { through: null, actorId: w.admin, now: NOW }))
      expect(c.ok, ctx()).toBe(true)
      closed = false
    } else {
      for (const op of ops) {
        const out = await step(w, op.name, op.run)
        expect(out.ok ? 'ok' : out.code, ctx()).toBe(closed && op.bound ? 'PERIOD_CLOSED' : 'ok')
      }
      // And once more where the first pass was refused: refused must have left them doable.
      if (closed) {
        const c = await step(w, 'reopen', () => closeBooks(w.db, { through: null, actorId: w.admin, now: NOW }))
        expect(c.ok).toBe(true)
        closed = false
        for (const op of ops.filter((o) => o.bound)) {
          const out = await step(w, `${op.name}#2`, op.run)
          expect(out.ok ? 'ok' : out.code, ctx()).toBe('ok')
        }
      }
    }
  }
}

describe('family: books closed, binding backdated cancels and edits', () => {
  it('every order of close / act / reopen, the acts in shuffled orders', async () => {
    const orders = permutations<'close' | 'ops' | 'reopen'>(['close', 'ops', 'reopen'])
    const seqs: { order: ('close' | 'ops' | 'reopen')[]; shuffle: number }[] = []
    for (const o of orders) seqs.push({ order: o, shuffle: 0 })
    for (let s = 1; s <= 4; s++) seqs.push({ order: ['close', 'ops', 'reopen'], shuffle: s })
    const run = sample(seqs, 6)
    for (const s of run) await runSeq('books', `${s.order.join(',')}#${s.shuffle}`, (w) => booksSequence(w, s.order, s.shuffle))
    console.log('books sequences', stats['books'], 'of', run.length, 'sampled from', seqs.length)
    reportFailures('books')
  }, 120_000)
})

/* ------------------------------------------------- repros: found here --- */

describe('found by the simulation', () => {
  /*
   * BUG. `refusedCorrection` (billing/correctGuards.ts) looks only at bills
   * whose `amended_from` is this bill -- its direct corrections. A bill A
   * corrected to A', and A' corrected to A'', leaves A cancelled with its one
   * direct correction (A') cancelled too, so A reads as free to correct: Bills
   * shows "Raise a corrected bill" on it, `amendBill(A)` succeeds, and paying
   * it issues A''' beside A'', which still stands. The same sale is now on two
   * issued invoices: stock out twice, the customer charged twice.
   */
  it('a bill whose correction was itself corrected cannot be raised again beside the standing one', async () => {
    const w = await world()
    const a = await sell(w, 3, 'credit', w.khata)
    const a1 = await openCorrection(w, a.billId!, 2)
    expect((await payDraft(w, a1.billId!)).ok).toBe(true)
    const a2 = await openCorrection(w, a1.billId!, 1)
    expect((await payDraft(w, a2.billId!)).ok).toBe(true)
    // A is cancelled, A' is cancelled, A'' stands.
    const again = await amendBill(w.db, { billId: a.billId!, actorId: w.admin, now: NOW })
    expect(again).toMatchObject({ ok: false, code: 'ALREADY_CORRECTED' })
    await w.db.close()
  })

  /*
   * BUG. `amendBill` carries `converted_from` onto the correction even when
   * the bill it corrects is already cancelled and its order has since been
   * cancelled (or amended, which cancels it). `submitBill` then runs
   * `applyBillFulfilment` against the cancelled order: a cancelled sales
   * order shows goods delivered, and after `amendDocument` the replacement
   * order still shows all of them open -- the goods can be billed again
   * against it. `applyBillFulfilment` (documents/fulfilment.ts) never asks
   * whether the order stands.
   */
  it('a corrected bill raised from a cancelled one does not deliver against a cancelled order', async () => {
    const w = await world()
    const order = await makeOrder(w, 5)
    const b = await billFromOrder(w, order, 2)
    expect((await cancelBill(w.db, { billId: b.billId!, actorId: w.admin, now: NOW })).ok).toBe(true)
    expect((await cancelDocument(w.db, { documentId: order, reason: 'customer gone', actorId: w.admin, now: NOW })).ok).toBe(true)
    const c = await openCorrection(w, b.billId!, 2)
    expect((await payDraft(w, c.billId!)).ok).toBe(true)
    const [line] = await w.db.query<{ fulfilled_qty: number }>('SELECT fulfilled_qty FROM document_items WHERE document_id = ?', [order])
    expect(line!.fulfilled_qty).toBe(0)
    await w.db.close()
  })
})

describe('found by the simulation, continued', () => {
  /*
   * BUG. `paidTwice` (discrepancies/checks.ts) takes what a bill had "on
   * account" from its `bill_payments` credit rows. An opening balance
   * (`recordOpeningBalance`, kind 'opening') is a bill with `credit_total`
   * set and no `bill_payments` row, so it reads as ₹0 on account, and the
   * second instalment against it raises "paid twice" on the problems page
   * for a customer who simply paid in two parts. `b.credit_total` is the
   * figure that is right for both kinds.
   */
  it('an opening balance paid in two parts is not "paid twice"', async () => {
    const w = await world()
    const ob = await recordOpeningBalance(w.db, { customerId: w.khata, amount: rupees(300), registerId: w.reg, actorId: w.admin, now: NOW })
    expect(ob.ok).toBe(true)
    for (let i = 0; i < 2; i++) {
      expect((await recordPayment(w.db, { customerId: w.khata, amount: rupees(100), method: 'cash', actorId: w.admin, now: NOW })).ok).toBe(true)
    }
    expect((await findDiscrepancies(w.db)).map((d) => d.kind)).not.toContain('paid_twice')
    await w.db.close()
  })

  /*
   * BUG. `cancelStockEntry` (stockEntry.ts) does not ask what `lockedBy`
   * (stockEntryEdit.ts) asks `amendStockEntry`: whether the entry is a
   * purchase order's delivery or a stock count's adjustment. Cancelled
   * directly, a delivery's goods leave the shelf while the order still reads
   * fully received -- it can then be neither received again (NOTHING_LEFT),
   * cancelled nor amended (FULLY_FULFILLED). The screen does not call it
   * today, but it is published from `@shopos/core/stock`.
   */
  it('a purchase order delivery cancelled on its own leaves the order open again, or is refused', async () => {
    const w = await world()
    const made = await createDocument(w.db, { kind: 'purchase_order', registerId: w.reg, supplierId: w.supplier, lines: [{ productId: w.pen, qty: fromUnits(10), rateOverride: rupees(40), rateIncludesTax: false }], actorId: w.admin, now: NOW })
    if (!made.ok) throw new Error(made.code)
    await submitDocument(w.db, { documentId: made.documentId, actorId: w.admin, now: NOW })
    const got = await receivePurchaseOrder(w.db, { purchaseOrderId: made.documentId, actorId: w.admin, now: NOW })
    if (!got.ok) throw new Error(got.code)
    const c = await cancelStockEntry(w.db, { entryId: got.stockEntryId, actorId: w.admin, now: NOW })
    const [line] = await w.db.query<{ fulfilled_qty: number }>('SELECT fulfilled_qty FROM document_items WHERE document_id = ?', [made.documentId])
    // Either refused, or the order is owed its ten again.
    expect(c.ok ? line!.fulfilled_qty : 0).toBe(0)
    await w.db.close()
  })

  /* The same gap from a count: its adjustment cancelled directly, and the
     count can then never be cancelled -- `cancelCount` throws a raw
     DocStatusError ("cannot cancel a cancelled stock entry") and the sheet
     stays submitted with its adjustment gone. */
  it('a count whose adjustment was cancelled directly can still be cancelled', async () => {
    const w = await world()
    const o = await openCount(w.db, { scope: { kind: 'chosen', productIds: [w.pen] }, actorId: w.admin, now: NOW })
    if (!o.ok) throw new Error(o.code)
    await setCounted(w.db, { countId: o.countId, productId: w.pen, countedQty: fromUnits(40) })
    const s = await submitCount(w.db, { countId: o.countId, actorId: w.admin, now: NOW })
    if (!s.ok) throw new Error(s.code)
    const c = await cancelStockEntry(w.db, { entryId: s.entryId!, actorId: w.admin, now: NOW })
    if (c.ok) expect((await cancelCount(w.db, { countId: o.countId, actorId: w.admin, now: NOW })).ok).toBe(true)
    await w.db.close()
  })
})

describe('arguable, pinned as it behaves today', () => {
  it('a quotation whose order was cancelled unbilled stays converted for good', async () => {
    const w = await world()
    const q = await makeOrder(w, 5, 'quotation')
    const so = await quotationToSalesOrder(w.db, { quotationId: q, actorId: w.admin, now: NOW })
    if (!so.ok) throw new Error(so.code)
    await submitDocument(w.db, { documentId: so.documentId, actorId: w.admin, now: NOW })
    expect((await cancelDocument(w.db, { documentId: so.documentId, reason: 'x', actorId: w.admin, now: NOW })).ok).toBe(true)
    expect(await quotationToSalesOrder(w.db, { quotationId: q, actorId: w.admin, now: NOW })).toMatchObject({ ok: false, code: 'NOTHING_LEFT' })
    expect(await cancelDocument(w.db, { documentId: q, reason: 'x', actorId: w.admin, now: NOW })).toMatchObject({ ok: false, code: 'FULLY_FULFILLED' })
    await w.db.close()
  })

  it('a cancelled bill in a closed month cannot be raised again, even dated today', async () => {
    const w = await world()
    const d = await createBill(w.db, { registerId: w.reg, lines: [{ productId: w.pen, qty: fromUnits(1) }], actorId: w.admin, now: EARLY })
    if (!d.ok) throw new Error(d.code)
    await submitBill(w.db, { billId: d.billId, payments: [{ method: 'cash', amount: d.grandTotal }], actorId: w.admin, now: EARLY })
    await cancelBill(w.db, { billId: d.billId, actorId: w.admin, now: EARLY })
    await closeBooks(w.db, { through: '2026-06-15', actorId: w.admin, now: NOW })
    expect(await amendBill(w.db, { billId: d.billId, actorId: w.admin, now: NOW })).toMatchObject({ ok: false, code: 'PERIOD_CLOSED' })
    await w.db.close()
  })

  it('an opening-balance bill is refused for editing as NO_LINES, and cancels', async () => {
    const w = await world()
    const ob = await recordOpeningBalance(w.db, { customerId: w.khata, amount: rupees(300), registerId: w.reg, actorId: w.admin, now: NOW })
    if (!ob.ok) throw new Error(ob.code)
    const [b] = await w.db.query<{ id: string }>('SELECT id FROM bills WHERE customer_id = ?', [w.khata])
    expect(await amendBill(w.db, { billId: b!.id, actorId: w.admin, now: NOW })).toMatchObject({ ok: false, code: 'NO_LINES' })
    expect((await cancelBill(w.db, { billId: b!.id, actorId: w.admin, now: NOW })).ok).toBe(true)
    await w.db.close()
  })
})


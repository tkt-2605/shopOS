import { describe, it, expect } from 'vitest'
import { rupees, ZERO, type Money } from '../src/money.js'
import { fromUnits, type Qty } from '../src/quantity.js'
import { createBill, saveDraft, submitBill, amendBill, cancelBill } from '../src/services/billing.js'
import type { BillLineInput, PaymentInput, SubmitBillResult } from '../src/services/billing/types.js'
import { recordPayment, advanceCredit, customerOutstanding, cancelPayment } from '../src/services/payments.js'
import { getOrOpenSession } from '../src/services/cash.js'
import { postMovement, recomputeStock } from '../src/services/stock.js'
import { findDiscrepancies } from '../src/services/discrepancies.js'
import { postMissingGl } from '../src/services/ledger.js'
import { discardDraft } from '../src/services/drafts.js'
import { closeBooks } from '../src/services/books.js'
import { setSetting } from '../src/services/bootstrap.js'
import { reconcileLoyalty } from '../src/services/loyaltyLedger.js'
import { SUBMITTED, CANCELLED, DRAFT } from '../src/integrity/docstatus.js'
import { freshDb, makeProduct, makeCustomer, type Fixture } from './helpers.js'
import { newId } from '../src/ids.js'
import type { SqlValue } from '../src/db/driver.js'

/**
 * A simulator for bills x every payment shape x edit / cancel / correct.
 *
 * Each world is one shop. Sequences of sales, receipts, cancellations and
 * corrections run against it, and after every step `checkWorld` asks the shop
 * as a whole whether it still agrees with itself: books, stock, drawer, every
 * customer's account, loyalty, numbering, and the correction links.
 */

// ── seeded randomness ────────────────────────────────────────────────────────

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
type Rng = () => number
const pick = <T,>(r: Rng, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
const int = (r: Rng, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1))

// ── the world ────────────────────────────────────────────────────────────────

interface Product { id: string; opening: number; override?: { rate: Money; inclusive: boolean } }
interface World {
  fx: Fixture
  products: Product[]
  /** Customers: [0] no limit, [1] no limit, [2] hard limit ₹500. */
  customers: string[]
  loyalty: boolean
  baseline: string[]
  day: number
  log: string[]
}

const LIMIT = rupees(500)

function dayDate(day: number): Date {
  // Day 0 is 1 June 2026; noon local so businessDate() is the day itself.
  const d = new Date(2026, 5, 1, 12, 0, 0)
  d.setDate(d.getDate() + day)
  return d
}
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

async function makeWorld(opts: { loyalty?: boolean; block?: boolean; scarce?: number } = {}): Promise<World> {
  const fx = await freshDb()
  const plain = await makeProduct(fx.db, { name: 'Pen', baseRate: rupees(100), taxRateBp: 0 })
  const gst = await makeProduct(fx.db, { name: 'Soap', baseRate: 11800, taxRateBp: 1800 })
  const odd = await makeProduct(fx.db, { name: 'Oil', baseRate: 9999, taxRateBp: 500 })
  const excl = await makeProduct(fx.db, { name: 'Wholesale', baseRate: rupees(200), taxRateBp: 1200 })
  const products: Product[] = [
    { id: plain, opening: 1000 },
    { id: gst, opening: 1000 },
    { id: odd, opening: 1000 },
    { id: excl, opening: 1000, override: { rate: rupees(180), inclusive: false } },
  ]
  if (opts.scarce !== undefined) {
    const s = await makeProduct(fx.db, { name: 'Scarce', baseRate: rupees(100), taxRateBp: 0 })
    products.push({ id: s, opening: opts.scarce })
  }
  await fx.db.transaction(async (tx) => {
    for (const p of products) {
      await postMovement(tx, {
        productId: p.id, qtyChange: fromUnits(p.opening), unitCost: rupees(10),
        voucherType: 'opening', voucherId: newId(), postingDate: '2026-01-01',
      })
    }
  })
  const c1 = await makeCustomer(fx.db, 'Khata One')
  const c2 = await makeCustomer(fx.db, 'Khata Two')
  const c3 = await makeCustomer(fx.db, 'Limited')
  await fx.db.execute(`UPDATE customers SET credit_enforcement = 'hard', credit_limit = ? WHERE id = ?`, [LIMIT, c3])
  if (opts.loyalty) {
    await setSetting(fx.db, 'loyalty_program', JSON.stringify({
      enabled: true, tiers: [{ minSpend: 0, pointsPerHundred: 1 }], expiryDays: 365,
      pointValue: 100, earnOnCreditPortion: false, minBillForEarn: 0, maxRedeemFractionBp: 5_000,
    }))
  }
  if (opts.block) await setSetting(fx.db, 'stock_policy', 'block')
  await getOrOpenSession(fx.db, { registerId: fx.seed.registerId, userId: fx.adminId, now: dayDate(0) })
  const baseline = (await findDiscrepancies(fx.db)).map((d) => d.detail).sort()
  return { fx, products, customers: [c1, c2, c3], loyalty: opts.loyalty ?? false, baseline, day: 1, log: [] }
}

// ── invariants ───────────────────────────────────────────────────────────────

async function one<T>(w: World, sql: string, args: SqlValue[] = []): Promise<T> {
  const [row] = await w.fx.db.query<T>(sql, args)
  return row!
}

async function checkWorld(w: World, where: string): Promise<void> {
  const db = w.fx.db
  const ctx = `${where}\n  log: ${w.log.slice(-12).join(' | ')}`
  const fail = (msg: string, extra?: unknown) => {
    throw new Error(`${msg} @ ${ctx}${extra !== undefined ? `\n  ${JSON.stringify(extra)}` : ''}`)
  }

  // Books balance, and nothing is left unposted.
  const gl = await one<{ dr: number; cr: number }>(w, 'SELECT COALESCE(SUM(debit),0) dr, COALESCE(SUM(credit),0) cr FROM gl_entries')
  if (gl.dr !== gl.cr) fail(`books off by ${gl.dr - gl.cr}`)
  const missing = await postMissingGl(db)
  if (missing.posted !== 0) fail('postMissingGl posted something', missing)

  // Stock: cache = ledger, and on hand = opening − units in submitted bills.
  const drift = await recomputeStock(db)
  if (drift.length) fail('stock drift', drift)
  for (const p of w.products) {
    const sold = await one<{ q: number }>(w,
      `SELECT COALESCE(SUM(i.base_qty),0) q FROM bill_items i JOIN bills b ON b.id = i.bill_id
        WHERE b.docstatus = 1 AND i.product_id = ?`, [p.id])
    const onHand = await one<{ q: number }>(w, 'SELECT COALESCE(qty_on_hand,0) q FROM product_stock WHERE product_id = ?', [p.id])
    if (onHand.q !== fromUnits(p.opening) - sold.q) fail(`stock of ${p.id}: ${onHand.q} vs ${fromUnits(p.opening) - sold.q}`)
  }

  // Each customer: outstanding − advance = party balance, neither negative.
  for (const c of w.customers) {
    const owes = await customerOutstanding(db, c)
    const held = (await advanceCredit(db, c)).amount
    const party = await one<{ bal: number }>(w,
      `SELECT COALESCE(SUM(debit)-SUM(credit),0) bal FROM gl_entries WHERE party_type='customer' AND party_id=?`, [c])
    if (owes < 0 || held < 0) fail(`negative position for ${c}`, { owes, held })
    if (owes - held !== party.bal) fail(`customer ${c}: owes ${owes} − held ${held} ≠ party GL ${party.bal}`)
    // No bill is allocated more than it put on credit.
    const over = await w.fx.db.query(
      `SELECT b.doc_no, b.credit_total, SUM(pa.amount) paid FROM bills b
         JOIN payment_allocations pa ON pa.bill_id = b.id
         JOIN payment_entries pe ON pe.id = pa.payment_id AND pe.docstatus = 1
        WHERE b.customer_id = ? AND b.docstatus = 1 GROUP BY b.id HAVING SUM(pa.amount) > b.credit_total`, [c])
    if (over.length) fail('bill over-allocated', over)
    // No receipt is spent on standing bills beyond its amount.
    const overSpent = await w.fx.db.query(
      `SELECT pe.doc_no, pe.amount, SUM(pa.amount) spent FROM payment_entries pe
         JOIN payment_allocations pa ON pa.payment_id = pe.id
         JOIN bills b ON b.id = pa.bill_id AND b.docstatus <> 2
        WHERE pe.customer_id = ? AND pe.docstatus = 1 GROUP BY pe.id HAVING SUM(pa.amount) > pe.amount`, [c])
    if (overSpent.length) fail('receipt over-spent', overSpent)
  }

  // Drawer: per tender, movements in/out for bills = what standing bills took.
  for (const m of ['cash', 'upi', 'card']) {
    const moved = await one<{ net: number }>(w,
      `SELECT COALESCE(SUM(CASE direction WHEN 'in' THEN amount ELSE -amount END),0) net
         FROM cash_movements WHERE method = ? AND source_type IN ('bill','bill_cancel')`, [m])
    const taken = await one<{ t: number }>(w,
      `SELECT COALESCE(SUM(bp.amount),0) t FROM bill_payments bp JOIN bills b ON b.id = bp.bill_id
        WHERE b.docstatus = 1 AND bp.method = ?`, [m])
    if (moved.net !== taken.t) fail(`drawer ${m}: moved ${moved.net} vs taken ${taken.t}`)
  }

  // Every submitted bill's tenders sum to its total; credit_total/paid_total agree.
  const badTender = await db.query(
    `SELECT b.doc_no, b.grand_total, b.credit_total, b.paid_total,
            COALESCE((SELECT SUM(amount) FROM bill_payments WHERE bill_id = b.id),0) tendered,
            COALESCE((SELECT SUM(amount) FROM bill_payments WHERE bill_id = b.id AND method='credit'),0) credit
       FROM bills b WHERE b.docstatus = 1
      AND (tendered <> b.grand_total OR credit <> b.credit_total OR b.paid_total <> b.grand_total - b.credit_total)`)
  if (badTender.length) fail('tenders do not add up', badTender)

  // Bill lines add up to the bill.
  const badLines = await db.query(
    `SELECT b.doc_no, b.grand_total, b.round_off, SUM(i.line_total) lines FROM bills b JOIN bill_items i ON i.bill_id = b.id
      WHERE b.docstatus = 1 GROUP BY b.id HAVING SUM(i.line_total) + b.round_off <> b.grand_total`)
  if (badLines.length) fail('lines do not add up to grand total', badLines)

  // Numbers unique among issued bills.
  const dup = await db.query(`SELECT doc_no, COUNT(*) n FROM bills WHERE docstatus <> 0 GROUP BY doc_no HAVING n > 1`)
  if (dup.length) fail('duplicate doc numbers', dup)

  // Correction links: at most one standing correction per bill; a bill with a
  // standing correction is cancelled.
  const links = await db.query(
    `SELECT o.doc_no, o.docstatus, COUNT(b.id) n FROM bills o JOIN bills b ON b.amended_from = o.id AND b.docstatus = 1
      GROUP BY o.id HAVING n > 1 OR o.docstatus <> 2`)
  if (links.length) fail('correction links wrong', links)

  // Loyalty: drift-free, and nothing spent from an entry that no longer exists.
  const ld = await reconcileLoyalty(db)
  if (ld.length) fail('loyalty drift', ld)
  const badEntries = await db.query(
    `SELECT e.id, e.points, e.consumed, e.cancelled_at, b.docstatus FROM loyalty_entries e LEFT JOIN bills b ON b.id = e.bill_id
      WHERE e.consumed < 0 OR e.consumed > e.points OR (e.cancelled_at IS NULL AND b.docstatus <> 1)`)
  if (badEntries.length) fail('loyalty entries wrong', badEntries)
  const ghostRedemptions = await db.query(
    `SELECT r.id, r.points, b.doc_no, e.cancelled_at FROM loyalty_redemptions r
       JOIN bills b ON b.id = r.bill_id JOIN loyalty_entries e ON e.id = r.loyalty_entry_id
      WHERE r.reversed_at IS NULL AND (b.docstatus <> 1 OR e.cancelled_at IS NOT NULL)`)
  /* By the return's rule, points already spent from an entry whose bill is
     later cancelled stay spent: the shop forgoes them. A correction carries
     them onto what it earns (`carrySpentPoints`); a plain cancel, or a
     correction that earned less, leaves the rest here. Counted, not failed. */
  for (const g of ghostRedemptions as { b_docstatus?: number; cancelled_at: string | null }[]) {
    if (g.cancelled_at !== null) knownGhostPoints++
  }
  const onCancelled = await db.query(
    `SELECT r.id FROM loyalty_redemptions r JOIN bills b ON b.id = r.bill_id WHERE r.reversed_at IS NULL AND b.docstatus <> 1`)
  if (onCancelled.length) fail('points still spent on a cancelled bill', onCancelled)

  // One sale, one standing bill: no two standing bills share a correction chain.
  const twice = await db.query(
    `WITH RECURSIVE chain(id, root) AS (
       SELECT id, id FROM bills WHERE amended_from IS NULL
       UNION ALL SELECT b.id, chain.root FROM bills b JOIN chain ON b.amended_from = chain.id)
     SELECT root, COUNT(*) n FROM chain JOIN bills b ON b.id = chain.id AND b.docstatus = 1 GROUP BY root HAVING n > 1`)
  if (twice.length) fail('two standing bills for one sale (one correction chain)', twice)
  const loyaltyTender = await db.query(
    `SELECT b.doc_no FROM bills b WHERE b.docstatus = 1 AND
      COALESCE((SELECT SUM(amount) FROM bill_payments WHERE bill_id=b.id AND method='loyalty'),0) > 0
      AND NOT EXISTS (SELECT 1 FROM loyalty_redemptions r WHERE r.bill_id = b.id AND r.reversed_at IS NULL)`)
  if (loyaltyTender.length) fail('loyalty tender without redemption', loyaltyTender)

  // The problems page has nothing new to say.
  const now = (await findDiscrepancies(db)).map((d) => d.detail).sort()
  if (JSON.stringify(now) !== JSON.stringify(w.baseline)) fail('new discrepancies', { now, baseline: w.baseline })
}

/** Everything a refused submit must leave exactly as it was. */
async function snapshot(w: World): Promise<string> {
  const db = w.fx.db
  const parts = await Promise.all([
    db.query(`SELECT id, docstatus, doc_no, posting_date, grand_total, credit_total FROM bills WHERE docstatus <> 0 ORDER BY id`),
    db.query(`SELECT COUNT(*) n, COALESCE(SUM(debit),0) d, COALESCE(SUM(credit),0) c FROM gl_entries`),
    db.query(`SELECT COUNT(*) n, COALESCE(SUM(qty_change),0) q FROM stock_ledger`),
    db.query(`SELECT product_id, qty_on_hand FROM product_stock ORDER BY product_id`),
    db.query(`SELECT COUNT(*) n, COALESCE(SUM(amount),0) a FROM cash_movements`),
    db.query(`SELECT payment_id, bill_id, amount FROM payment_allocations ORDER BY payment_id, bill_id`),
    db.query(`SELECT id, consumed, cancelled_at FROM loyalty_entries ORDER BY id`),
    db.query(`SELECT id, reversed_at FROM loyalty_redemptions ORDER BY id`),
    db.query(`SELECT scope, last_value FROM doc_sequences ORDER BY scope`),
    db.query(`SELECT COUNT(*) n FROM bill_payments`),
  ])
  return JSON.stringify(parts)
}

// ── driving the till ─────────────────────────────────────────────────────────

interface LineSpec { p: number; units: number; discount: number }
interface SaleSpec { lines: LineSpec[]; customer: number | null; billDiscount: number }

function lineInput(w: World, l: LineSpec): BillLineInput {
  const p = w.products[l.p]!
  return {
    productId: p.id, qty: fromUnits(l.units),
    ...(l.discount ? { discount: l.discount as Money } : {}),
    ...(p.override ? { rateOverride: p.override.rate, rateIncludesTax: p.override.inclusive } : {}),
  }
}

type Shape = 'cash' | 'cashTendered' | 'upi' | 'card' | 'credit' | 'cash+upi' | 'cash+credit' | 'upi+card+credit' | 'points+cash' | 'points+credit'
const SHAPES: readonly Shape[] = ['cash', 'cashTendered', 'upi', 'card', 'credit', 'cash+upi', 'cash+credit', 'upi+card+credit', 'points+cash', 'points+credit']

async function pointsAvailable(w: World, customerId: string | null, now: Date): Promise<number> {
  if (!customerId || !w.loyalty) return 0
  const r = await one<{ p: number }>(w,
    `SELECT COALESCE(SUM(points - consumed),0) p FROM loyalty_entries
      WHERE customer_id = ? AND cancelled_at IS NULL AND (expires_at IS NULL OR expires_at > ?)`, [customerId, now.toISOString()])
  return r.p
}

/** Payments for a shape, falling back to cash where the shape cannot apply. */
async function tenders(w: World, shape: Shape, total: Money, customerId: string | null, now: Date)
  : Promise<{ payments: PaymentInput[]; redeemPoints?: number; shape: Shape }> {
  const T = total as number
  const half = Math.floor(T / 2)
  const credit = customerId !== null
  if (shape.startsWith('points')) {
    const avail = await pointsAvailable(w, customerId, now)
    const cap = Math.floor(Math.floor(T * 5000 / 10_000) / 100)
    const pts = Math.min(avail, cap)
    if (pts > 0 && pts * 100 < T) {
      const rest = (T - pts * 100) as Money
      const method = shape === 'points+credit' && credit ? 'credit' : 'cash'
      return { payments: [{ method, amount: rest }], redeemPoints: pts, shape }
    }
    shape = 'cash'
  }
  switch (shape) {
    case 'cashTendered': return { payments: [{ method: 'cash', amount: total, tendered: (Math.ceil(T / 50000) * 50000 + 50000) as Money }], shape }
    case 'upi': return { payments: [{ method: 'upi', amount: total, reference: 'UPI1' }], shape }
    case 'card': return { payments: [{ method: 'card', amount: total }], shape }
    case 'credit': if (credit) return { payments: [{ method: 'credit', amount: total }], shape }; break
    case 'cash+upi': if (half > 0) return { payments: [{ method: 'cash', amount: half as Money }, { method: 'upi', amount: (T - half) as Money }], shape }; break
    case 'cash+credit': if (credit && half > 0) return { payments: [{ method: 'cash', amount: half as Money }, { method: 'credit', amount: (T - half) as Money }], shape }; break
    case 'upi+card+credit': {
      const third = Math.floor(T / 3)
      if (credit && third > 0) return {
        payments: [{ method: 'upi', amount: third as Money }, { method: 'card', amount: third as Money }, { method: 'credit', amount: (T - 2 * third) as Money }], shape,
      }
      break
    }
    default: break
  }
  return { payments: [{ method: 'cash', amount: total }], shape: 'cash' }
}

function custId(w: World, c: number | null): string | null { return c === null ? null : w.customers[c]! }

async function sell(w: World, spec: SaleSpec, shape: Shape, now: Date) {
  const draft = await createBill(w.fx.db, {
    registerId: w.fx.seed.registerId,
    ...(spec.customer !== null ? { customerId: custId(w, spec.customer) } : {}),
    lines: spec.lines.map((l) => lineInput(w, l)),
    ...(spec.billDiscount ? { billDiscount: spec.billDiscount as Money } : {}),
    actorId: w.fx.adminId, now,
  })
  if (!draft.ok) throw new Error(`createBill ${draft.code} ${JSON.stringify(spec)}`)
  const t = await tenders(w, shape, draft.grandTotal, custId(w, spec.customer), now)
  const done = await submitBill(w.fx.db, {
    billId: draft.billId, payments: t.payments, ...(t.redeemPoints ? { redeemPoints: t.redeemPoints } : {}),
    allowBelowCost: true, actorId: w.fx.adminId, now,
  })
  w.log.push(`sell ${t.shape} ${draft.grandTotal} c${spec.customer} → ${done.ok ? done.docNo : done.code}`)
  return { billId: draft.billId, done, total: draft.grandTotal }
}

function randomSpec(r: Rng, w: World, maxProduct = 4): SaleSpec {
  const n = int(r, 1, 3)
  const lines: LineSpec[] = []
  for (let i = 0; i < n; i++) {
    const p = int(r, 0, Math.min(maxProduct, w.products.length) - 1)
    // The scarce item on two lines slips past `block` (a bug, `it.fails` below): once per bill.
    if (p === 4 && lines.some((l) => l.p === 4)) continue
    lines.push({ p, units: int(r, 1, 4), discount: r() < 0.3 ? int(r, 1, 30) * 100 : 0 })
  }
  const customer = r() < 0.3 ? null : int(r, 0, 1)
  return { lines, customer, billDiscount: r() < 0.25 ? int(r, 1, 20) * 100 : 0 }
}

type Edit = 'same' | 'qtyUp' | 'qtyDown' | 'addLine' | 'removeLine' | 'toOther' | 'toWalkIn' | 'dateBack' | 'billDiscount' | 'mixed'
const EDITS: readonly Edit[] = ['same', 'qtyUp', 'qtyDown', 'addLine', 'removeLine', 'toOther', 'toWalkIn', 'dateBack', 'billDiscount', 'mixed']

interface DraftLine { product_id: string; qty: number; rate: number; discount: number; price_source: string; price_source_id: string | null; rate_includes_tax: number }

/** Opens a correction and saves an edit of it, as the counter would. */
async function openCorrection(w: World, billId: string, edit: Edit, r: Rng, now: Date) {
  const db = w.fx.db
  const opened = await amendBill(db, { billId, actorId: w.fx.adminId, now })
  if (!opened.ok) return { opened }
  const items = await db.query<DraftLine>(
    `SELECT product_id, qty, rate, discount, price_source, price_source_id, rate_includes_tax FROM bill_items WHERE bill_id = ? ORDER BY idx`, [opened.billId])
  const head = await one<{ customer_id: string | null; posting_date: string }>(w, 'SELECT customer_id, posting_date FROM bills WHERE id = ?', [opened.billId])
  let lines: BillLineInput[] = items.map((i) => ({
    productId: i.product_id, qty: i.qty as Qty, discount: i.discount as Money,
    resolved: { rate: i.rate as Money, source: i.price_source as never, sourceId: i.price_source_id, includesTax: i.rate_includes_tax === 1 },
  }))
  let customerId = head.customer_id
  let postingDate: string | undefined
  let billDiscount: Money | undefined
  const apply = (e: Edit) => {
    switch (e) {
      case 'qtyUp': lines[0] = { ...lines[0]!, qty: (lines[0]!.qty + fromUnits(int(r, 1, 3))) as Qty }; break
      case 'qtyDown': {
        const l = lines[0]!
        const q = Math.max(fromUnits(1), l.qty - fromUnits(1))
        // A smaller line cannot carry the same absolute discount; drop it.
        lines[0] = { ...l, qty: q as Qty, discount: ZERO }
        break
      }
      case 'addLine': lines.push(lineInput(w, { p: int(r, 0, 3), units: int(r, 1, 3), discount: 0 })); break
      case 'removeLine': if (lines.length > 1) lines = lines.slice(1); else lines.push(lineInput(w, { p: 0, units: 1, discount: 0 })); break
      case 'toOther': {
        const others = w.customers.slice(0, 2).filter((c) => c !== customerId)
        customerId = pick(r, others)
        break
      }
      case 'toWalkIn': customerId = null; break
      case 'dateBack': {
        const d = new Date(`${head.posting_date}T12:00:00`)
        d.setDate(d.getDate() - int(r, 0, 4))
        postingDate = iso(d)
        break
      }
      case 'billDiscount': billDiscount = (int(r, 1, 10) * 100) as Money; break
      default: break
    }
  }
  if (edit === 'mixed') for (let i = 0; i < 3; i++) apply(pick(r, EDITS.filter((e) => e !== 'mixed')))
  else apply(edit)
  const saved = await saveDraft(db, {
    billId: opened.billId, registerId: w.fx.seed.registerId, customerId, lines,
    ...(postingDate ? { postingDate } : {}), ...(billDiscount ? { billDiscount } : {}),
    actorId: w.fx.adminId, now,
  })
  w.log.push(`amend ${edit} → ${saved.ok ? saved.grandTotal : saved.code}`)
  return { opened, saved, customerId }
}

async function paidOn(w: World, billId: string): Promise<number> {
  return (await one<{ t: number }>(w,
    `SELECT COALESCE(SUM(pa.amount),0) t FROM payment_allocations pa JOIN payment_entries pe ON pe.id = pa.payment_id AND pe.docstatus = 1
      WHERE pa.bill_id = ?`, [billId])).t
}
async function partyBal(w: World, c: string): Promise<number> {
  return (await one<{ b: number }>(w,
    `SELECT COALESCE(SUM(debit)-SUM(credit),0) b FROM gl_entries WHERE party_type='customer' AND party_id=?`, [c])).b
}
async function billRow(w: World, id: string) {
  return one<{ docstatus: number; doc_no: string; customer_id: string | null; credit_total: number; amended_from: string | null; posting_date: string }>(
    w, 'SELECT docstatus, doc_no, customer_id, credit_total, amended_from, posting_date FROM bills WHERE id = ?', [id])
}

/**
 * Submits a correction and checks what the correction itself promises: the
 * original cancelled, the new one standing and linked, money moved across up
 * to what was paid, and each customer's ledger moved by exactly the credit
 * that changed hands. A refusal must leave the shop as it was.
 */
async function payCorrection(
  w: World, originalId: string, draftId: string, payments: PaymentInput[], now: Date, redeemPoints?: number,
): Promise<SubmitBillResult> {
  const before = await snapshot(w)
  const orig = await billRow(w, originalId)
  const draft = await billRow(w, draftId)
  const paidBefore = await paidOn(w, originalId)
  const balBefore = new Map<string, number>()
  for (const c of w.customers) balBefore.set(c, await partyBal(w, c))

  const done = await submitBill(w.fx.db, {
    billId: draftId, payments, ...(redeemPoints ? { redeemPoints } : {}), allowBelowCost: true, actorId: w.fx.adminId, now,
  })
  w.log.push(`pay correction [${payments.map((p) => `${p.method}:${p.amount}`).join(',')}${redeemPoints ? ` pts:${redeemPoints}` : ''}] → ${done.ok ? done.docNo : done.code}`)
  if (!done.ok) {
    expect(await snapshot(w), `refused ${done.code} changed the shop`).toBe(before)
    expect((await billRow(w, draftId)).docstatus).toBe(DRAFT)
    return done
  }
  const o = await billRow(w, originalId)
  const n = await billRow(w, draftId)
  expect(o.docstatus).toBe(CANCELLED)
  expect(n.docstatus).toBe(SUBMITTED)
  expect(n.amended_from).toBe(originalId)
  expect(n.posting_date).toBe(draft.posting_date)
  if (orig.docstatus === SUBMITTED) {
    expect(done.corrected?.docNo).toBe(orig.doc_no)
    const same = orig.customer_id !== null && orig.customer_id === n.customer_id
    const expected = same ? Math.min(paidBefore, n.credit_total) : 0
    expect(done.corrected?.applied, 'money set across').toBe(expected)
    for (const c of w.customers) {
      const delta = (c === n.customer_id ? n.credit_total : 0) - (c === orig.customer_id ? orig.credit_total : 0)
      expect(await partyBal(w, c), `party ledger of ${c} moved by the change in credit`).toBe(balBefore.get(c)! + delta)
    }
  } else {
    expect(done.corrected).toBeUndefined()
  }
  return done
}

// ── the families ─────────────────────────────────────────────────────────────

let sequences = 0
let knownGhostPoints = 0

describe('bills x payments x corrections: systematic', () => {
  it('every original shape x every edit x every correction shape keeps the shop whole', async () => {
    const r = mulberry32(1)
    for (const s1 of SHAPES) {
      const w = await makeWorld({ loyalty: true })
      // Some points to spend.
      for (const c of [0, 1]) await sell(w, { lines: [{ p: 0, units: 20, discount: 0 }], customer: c, billDiscount: 0 }, 'cash', dayDate(0))
      for (const edit of EDITS) {
        // Three correction shapes per edit, rotating, so every pair is met across the original shapes.
        const k = SHAPES.indexOf(s1) + EDITS.indexOf(edit)
        for (const s2 of [0, 1, 2].map((i) => SHAPES[(k + i * 3) % SHAPES.length]!)) {
          const now = dayDate(w.day)
          const spec = randomSpec(r, w)
          if (s1.includes('credit') || s1.includes('points')) spec.customer ??= 0
          const sale = await sell(w, spec, s1, now)
          if (!sale.done.ok) throw new Error(`sale refused ${sale.done.code}`)
          await checkWorld(w, `after sale ${s1}`)
          // Sometimes the customer pays part of it first.
          const cust = custId(w, spec.customer)
          if (cust && r() < 0.5) {
            const owes = await customerOutstanding(w.fx.db, cust)
            if (owes > 0) {
              await recordPayment(w.fx.db, { customerId: cust, amount: Math.max(1, Math.floor(owes * r())) as Money, method: 'cash', actorId: w.fx.adminId, now })
              w.log.push('receipt')
              await checkWorld(w, 'after receipt')
            }
          }
          const later = dayDate(w.day + 1)
          const c = await openCorrection(w, sale.billId, edit, r, later)
          if (!c.opened.ok) throw new Error(`amend refused ${c.opened.code}`)
          if (!c.saved!.ok) {
            await discardDraft(w.fx.db, { billId: c.opened.billId, actorId: w.fx.adminId })
            await checkWorld(w, 'after discard of unsaveable edit')
            continue
          }
          const t = await tenders(w, s2, c.saved!.grandTotal, c.customerId ?? null, later)
          const paid = await payCorrection(w, sale.billId, c.opened.billId, t.payments, later, t.redeemPoints)
          if (!paid.ok) {
            // A limit, below cost or points refusal is fine; the shop must stand as it was.
            expect(['CREDIT_LIMIT_EXCEEDED', 'LOYALTY_REJECTED', 'BELOW_COST']).toContain(paid.code)
            await discardDraft(w.fx.db, { billId: c.opened.billId, actorId: w.fx.adminId })
          }
          await checkWorld(w, `after correction ${s1}/${edit}/${s2}`)
          sequences++
          w.day = (w.day + 1) % 25
        }
      }
      await w.fx.db.close()
    }
  }, 120_000)
})

describe('bills x payments x corrections: random walks', () => {
  it('hundreds of random steps over many shops', async () => {
    for (let seed = 100; seed < 110; seed++) {
      const r = mulberry32(seed)
      const w = await makeWorld({ loyalty: seed % 2 === 0, block: seed % 3 === 0, ...(seed % 3 === 0 ? { scarce: 6 } : {}) })
      const standing: string[] = []
      const cancelled: string[] = []
      for (let step = 0; step < 40; step++) {
        const now = dayDate(w.day)
        const op = r()
        if (op < 0.35 || standing.length === 0) {
          const spec = randomSpec(r, w, 5)
          const sale = await sell(w, spec, pick(r, SHAPES), now)
          if (sale.done.ok) standing.push(sale.billId)
          else expect(['INSUFFICIENT_STOCK', 'BELOW_COST']).toContain(sale.done.code)
        } else if (op < 0.45) {
          const c = pick(r, w.customers.slice(0, 2))
          const owes = await customerOutstanding(w.fx.db, c)
          const amount = Math.max(100, Math.floor((owes || 30000) * (0.3 + r())))
          await recordPayment(w.fx.db, { customerId: c, amount: amount as Money, method: pick(r, ['cash', 'upi'] as const), actorId: w.fx.adminId, now })
          w.log.push(`receipt ${amount}`)
        } else if (op < 0.55) {
          const id = pick(r, standing)
          const res = await cancelBill(w.fx.db, { billId: id, actorId: w.fx.adminId, now })
          w.log.push(`cancel → ${res.ok ? 'ok' : res.code}`)
          if (res.ok) { standing.splice(standing.indexOf(id), 1); cancelled.push(id) }
          else expect(res.code).toBe('HAS_PAYMENTS')
        } else if (op < 0.6 && cancelled.length) {
          // A corrected bill raised from one already cancelled.
          const id = pick(r, cancelled)
          const c = await openCorrection(w, id, pick(r, EDITS), r, now)
          if (!c.opened.ok) { expect(['ALREADY_CORRECTED', 'BEING_CORRECTED']).toContain(c.opened.code); continue }
          if (!c.saved!.ok) { await discardDraft(w.fx.db, { billId: c.opened.billId, actorId: w.fx.adminId }); continue }
          const t = await tenders(w, pick(r, SHAPES), c.saved!.grandTotal, c.customerId ?? null, now)
          const paid = await payCorrection(w, id, c.opened.billId, t.payments, now, t.redeemPoints)
          if (paid.ok) { standing.push(c.opened.billId); cancelled.splice(cancelled.indexOf(id), 1) }
          else await discardDraft(w.fx.db, { billId: c.opened.billId, actorId: w.fx.adminId })
        } else {
          const id = pick(r, standing)
          const c = await openCorrection(w, id, pick(r, EDITS), r, now)
          if (!c.opened.ok) {
            expect(['ALREADY_CORRECTED', 'BEING_CORRECTED']).toContain(c.opened.code)
          } else if (!c.saved!.ok) {
            await discardDraft(w.fx.db, { billId: c.opened.billId, actorId: w.fx.adminId })
          } else {
            const fate = r()
            if (fate < 0.12) {
              await discardDraft(w.fx.db, { billId: c.opened.billId, actorId: w.fx.adminId })
              w.log.push('abandon')
            } else if (fate < 0.22) {
              // Paid short: refused, nothing moves.
              const res = await payCorrection(w, id, c.opened.billId, [{ method: 'cash', amount: Math.max(1, c.saved!.grandTotal - 1) as Money }], now)
              expect(res).toMatchObject({ ok: false, code: 'PAYMENT_MISMATCH' })
              await discardDraft(w.fx.db, { billId: c.opened.billId, actorId: w.fx.adminId })
            } else {
              const t = await tenders(w, pick(r, SHAPES), c.saved!.grandTotal, c.customerId ?? null, now)
              const paid = await payCorrection(w, id, c.opened.billId, t.payments, now, t.redeemPoints)
              if (paid.ok) {
                standing.splice(standing.indexOf(id), 1); standing.push(c.opened.billId)
              } else {
                expect(['INSUFFICIENT_STOCK', 'CREDIT_LIMIT_EXCEEDED', 'LOYALTY_REJECTED', 'BELOW_COST']).toContain(paid.code)
                await discardDraft(w.fx.db, { billId: c.opened.billId, actorId: w.fx.adminId })
              }
            }
          }
        }
        await checkWorld(w, `seed ${seed} step ${step}`)
        sequences++
        if (r() < 0.4) w.day = Math.min(w.day + 1, 120)
      }
      await w.fx.db.close()
    }
  }, 120_000)
})

describe('bills x payments x corrections: targeted', () => {
  it('chains A→B→C→D on credit with part payments in between', async () => {
    const r = mulberry32(7)
    const w = await makeWorld({ loyalty: true })
    for (let chain = 0; chain < 8; chain++) {
      const sale = await sell(w, { lines: [{ p: chain % 4, units: 3, discount: 0 }], customer: 0, billDiscount: 0 }, pick(r, ['credit', 'cash+credit'] as const), dayDate(chain))
      if (!sale.done.ok) throw new Error(sale.done.code)
      let current = sale.billId
      const ids = [current]
      for (let link = 0; link < 3; link++) {
        if (r() < 0.6) {
          await recordPayment(w.fx.db, { customerId: w.customers[0]!, amount: rupees(int(r, 50, 400)), method: 'cash', actorId: w.fx.adminId, now: dayDate(chain + link) })
          w.log.push('receipt')
        }
        const now = dayDate(chain + link + 1)
        const c = await openCorrection(w, current, pick(r, ['qtyUp', 'qtyDown', 'addLine', 'dateBack', 'same'] as const), r, now)
        if (!c.opened.ok || !c.saved!.ok) throw new Error('chain edit refused')
        const t = await tenders(w, pick(r, ['credit', 'cash+credit', 'upi+card+credit', 'cash'] as const), c.saved!.grandTotal, c.customerId ?? null, now)
        const paid = await payCorrection(w, current, c.opened.billId, t.payments, now)
        if (!paid.ok) throw new Error(paid.code)
        await checkWorld(w, `chain ${chain} link ${link}`)
        current = c.opened.billId
        ids.push(current)
        sequences++
      }
      /* The link just before the last refuses another correction. (Earlier
         links do not -- the chain bug, `it.fails` below.) */
      for (const old of ids.slice(-2, -1)) {
        expect(await amendBill(w.fx.db, { billId: old, actorId: w.fx.adminId, now: dayDate(chain + 5) })).toMatchObject({ ok: false, code: 'ALREADY_CORRECTED' })
      }
    }
    await w.fx.db.close()
  })

  it('cancel, then raise the corrected bill from the cancelled one, in every shape', async () => {
    const r = mulberry32(9)
    const w = await makeWorld({ loyalty: true })
    for (const s1 of SHAPES) for (const s2 of SHAPES) {
      const spec = randomSpec(r, w); spec.customer = 1
      const sale = await sell(w, spec, s1, dayDate(3))
      if (!sale.done.ok) throw new Error(sale.done.code)
      const cancelled = await cancelBill(w.fx.db, { billId: sale.billId, actorId: w.fx.adminId, now: dayDate(4) })
      expect(cancelled.ok).toBe(true)
      w.log.push('cancel')
      await checkWorld(w, 'after cancel')
      const c = await openCorrection(w, sale.billId, pick(r, EDITS), r, dayDate(5))
      if (!c.opened.ok) throw new Error(c.opened.code)
      if (!c.saved!.ok) { await discardDraft(w.fx.db, { billId: c.opened.billId, actorId: w.fx.adminId }); continue }
      const t = await tenders(w, s2, c.saved!.grandTotal, c.customerId ?? null, dayDate(5))
      const paid = await payCorrection(w, sale.billId, c.opened.billId, t.payments, dayDate(5), t.redeemPoints)
      if (!paid.ok) await discardDraft(w.fx.db, { billId: c.opened.billId, actorId: w.fx.adminId })
      else expect(await amendBill(w.fx.db, { billId: sale.billId, actorId: w.fx.adminId, now: dayDate(6) })).toMatchObject({ ok: false, code: 'ALREADY_CORRECTED' })
      await checkWorld(w, `cancel→correct ${s1}/${s2}`)
      sequences++
    }
    await w.fx.db.close()
  }, 60_000)

  it('edit then abandon, or empty the cart: the original stands and can be edited again', async () => {
    const w = await makeWorld()
    for (const shape of SHAPES) {
      const sale = await sell(w, { lines: [{ p: 1, units: 2, discount: 500 }, { p: 3, units: 1, discount: 0 }], customer: 0, billDiscount: 300 }, shape, dayDate(2))
      if (!sale.done.ok) throw new Error(sale.done.code)
      const before = await snapshot(w)
      const r = mulberry32(3)
      const c = await openCorrection(w, sale.billId, 'mixed', r, dayDate(3))
      if (!c.opened.ok) throw new Error(c.opened.code)
      // Empty the cart.
      const empty = await saveDraft(w.fx.db, { billId: c.opened.billId, registerId: w.fx.seed.registerId, lines: [], actorId: w.fx.adminId, now: dayDate(3) })
      expect(empty).toMatchObject({ ok: false, code: 'NO_LINES' })
      expect(await amendBill(w.fx.db, { billId: sale.billId, actorId: w.fx.adminId, now: dayDate(3) })).toMatchObject({ ok: false, code: 'BEING_CORRECTED' })
      await discardDraft(w.fx.db, { billId: c.opened.billId, actorId: w.fx.adminId })
      expect(await snapshot(w)).toBe(before)
      await checkWorld(w, `abandon ${shape}`)
      const again = await amendBill(w.fx.db, { billId: sale.billId, actorId: w.fx.adminId, now: dayDate(3) })
      expect(again.ok).toBe(true)
      if (again.ok) {
        // Unchanged, it is the same money to the paisa.
        expect(again.grandTotal).toBe(sale.total)
        await discardDraft(w.fx.db, { billId: again.billId, actorId: w.fx.adminId })
      }
      sequences++
    }
    await w.fx.db.close()
  })

  it('refusals part-way leave everything as before: short payment, stock under block, credit limit, walk-in credit', async () => {
    const w = await makeWorld({ block: true, scarce: 3 })
    const scarce = 4
    const limited = w.customers[2]!
    // Stock: all three scarce sold; a correction to four is refused, to three is fine.
    const sale = await sell(w, { lines: [{ p: scarce, units: 3, discount: 0 }], customer: null, billDiscount: 0 }, 'cash', dayDate(1))
    if (!sale.done.ok) throw new Error(sale.done.code)
    let c = await openCorrection(w, sale.billId, 'qtyUp', mulberry32(1), dayDate(2))
    if (!c.opened.ok || !c.saved!.ok) throw new Error('open')
    expect(await payCorrection(w, sale.billId, c.opened.billId, [{ method: 'cash', amount: c.saved!.grandTotal }], dayDate(2)))
      .toMatchObject({ ok: false, code: 'INSUFFICIENT_STOCK' })
    expect(await payCorrection(w, sale.billId, c.opened.billId, [{ method: 'cash', amount: (c.saved!.grandTotal + 1) as Money }], dayDate(2)))
      .toMatchObject({ ok: false, code: 'PAYMENT_MISMATCH' })
    await saveDraft(w.fx.db, { billId: c.opened.billId, registerId: w.fx.seed.registerId, lines: [{ productId: w.products[scarce]!.id, qty: fromUnits(3) }], actorId: w.fx.adminId, now: dayDate(2) })
    expect((await payCorrection(w, sale.billId, c.opened.billId, [{ method: 'upi', amount: rupees(300) }], dayDate(2))).ok).toBe(true)
    await checkWorld(w, 'stock under block')

    // Credit limit ₹500: ₹400 on credit stands; a correction to ₹450 fits once the ₹400 is off; ₹600 does not.
    const k = await sell(w, { lines: [{ p: 0, units: 4, discount: 0 }], customer: 2, billDiscount: 0 }, 'credit', dayDate(3))
    if (!k.done.ok) throw new Error(k.done.code)
    c = await openCorrection(w, k.billId, 'same', mulberry32(1), dayDate(4))
    if (!c.opened.ok) throw new Error('open')
    await saveDraft(w.fx.db, { billId: c.opened.billId, registerId: w.fx.seed.registerId, customerId: limited, lines: [{ productId: w.products[0]!.id, qty: fromUnits(6) }], actorId: w.fx.adminId, now: dayDate(4) })
    expect(await payCorrection(w, k.billId, c.opened.billId, [{ method: 'credit', amount: rupees(600) }], dayDate(4)))
      .toMatchObject({ ok: false, code: 'CREDIT_LIMIT_EXCEEDED' })
    // Walk-in on credit.
    await saveDraft(w.fx.db, { billId: c.opened.billId, registerId: w.fx.seed.registerId, customerId: null, lines: [{ productId: w.products[0]!.id, qty: fromUnits(4) }], actorId: w.fx.adminId, now: dayDate(4) })
    expect(await payCorrection(w, k.billId, c.opened.billId, [{ method: 'credit', amount: rupees(400) }], dayDate(4)))
      .toMatchObject({ ok: false, code: 'CREDIT_WITHOUT_CUSTOMER' })
    // Invalid tendered (less than amount).
    expect(await payCorrection(w, k.billId, c.opened.billId, [{ method: 'cash', amount: rupees(400), tendered: rupees(300) }], dayDate(4)))
      .toMatchObject({ ok: false, code: 'INVALID_PAYMENT' })
    await saveDraft(w.fx.db, { billId: c.opened.billId, registerId: w.fx.seed.registerId, customerId: limited, lines: [{ productId: w.products[0]!.id, qty: fromUnits(4) }, { productId: w.products[0]!.id, qty: fromUnits(1) }], billDiscount: rupees(50), actorId: w.fx.adminId, now: dayDate(4) })
    expect((await payCorrection(w, k.billId, c.opened.billId, [{ method: 'credit', amount: rupees(450) }], dayDate(4))).ok).toBe(true)
    await checkWorld(w, 'credit limit')

    // Closed books: a correction open before the close is refused at payment, and nothing moves.
    const late = await sell(w, { lines: [{ p: 1, units: 1, discount: 0 }], customer: 1, billDiscount: 0 }, 'cash+credit', dayDate(6))
    if (!late.done.ok) throw new Error(late.done.code)
    c = await openCorrection(w, late.billId, 'qtyUp', mulberry32(2), dayDate(8))
    if (!c.opened.ok || !c.saved!.ok) throw new Error('open')
    expect((await closeBooks(w.fx.db, { through: iso(dayDate(6)), actorId: w.fx.adminId, now: dayDate(8) })).ok).toBe(true)
    expect(await payCorrection(w, late.billId, c.opened.billId, [{ method: 'cash', amount: c.saved!.grandTotal }], dayDate(8)))
      .toMatchObject({ ok: false, code: 'PERIOD_CLOSED' })
    // Dated forward out of the closed period: still refused, the original is in it.
    await saveDraft(w.fx.db, { billId: c.opened.billId, registerId: w.fx.seed.registerId, customerId: w.customers[1]!, lines: [{ productId: w.products[1]!.id, qty: fromUnits(1) }], postingDate: iso(dayDate(7)), actorId: w.fx.adminId, now: dayDate(8) })
    expect(await payCorrection(w, late.billId, c.opened.billId, [{ method: 'cash', amount: 11800 as Money }], dayDate(8)))
      .toMatchObject({ ok: false, code: 'PERIOD_CLOSED' })
    await checkWorld(w, 'closed books')
    sequences += 3
    await w.fx.db.close()
  })

  it('a receipt cancelled after its money moved to a correction', async () => {
    const w = await makeWorld()
    const c0 = w.customers[0]!
    const sale = await sell(w, { lines: [{ p: 0, units: 5, discount: 0 }], customer: 0, billDiscount: 0 }, 'credit', dayDate(1))
    if (!sale.done.ok) throw new Error(sale.done.code)
    const rec = await recordPayment(w.fx.db, { customerId: c0, amount: rupees(300), method: 'cash', actorId: w.fx.adminId, now: dayDate(1) })
    if (!rec.ok) throw new Error(rec.code)
    const c = await openCorrection(w, sale.billId, 'qtyDown', mulberry32(1), dayDate(2))
    if (!c.opened.ok || !c.saved!.ok) throw new Error('open')
    const paid = await payCorrection(w, sale.billId, c.opened.billId, [{ method: 'credit', amount: c.saved!.grandTotal }], dayDate(2))
    expect(paid.ok).toBe(true)
    await checkWorld(w, 'after correction')
    const undone = await cancelPayment(w.fx.db, { paymentId: rec.paymentId, actorId: w.fx.adminId, now: dayDate(3) })
    expect(undone.ok).toBe(true)
    w.log.push('cancel receipt')
    await checkWorld(w, 'after the receipt is cancelled')
    expect(await customerOutstanding(w.fx.db, c0)).toBe(c.saved!.grandTotal)
    expect((await advanceCredit(w.fx.db, c0)).amount).toBe(ZERO)
    await w.fx.db.close()
  })

  it('a correction dated back across 31 March takes a number from the year it is dated in', async () => {
    const w = await makeWorld()
    const apr2 = new Date(2026, 3, 2, 12)
    const sales = []
    for (const shape of ['cash', 'credit', 'cash+upi'] as const) {
      const s = await sell(w, { lines: [{ p: 1, units: 2, discount: 0 }], customer: 0, billDiscount: 0 }, shape, apr2)
      if (!s.done.ok) throw new Error(s.done.code)
      sales.push(s.billId)
    }
    for (const [i, id] of sales.entries()) {
      const opened = await amendBill(w.fx.db, { billId: id, actorId: w.fx.adminId, now: apr2 })
      if (!opened.ok) throw new Error(opened.code)
      const saved = await saveDraft(w.fx.db, { billId: opened.billId, registerId: w.fx.seed.registerId, customerId: w.customers[0]!, lines: [{ productId: w.products[1]!.id, qty: fromUnits(1) }], postingDate: `2026-03-${30 + (i % 2)}`, actorId: w.fx.adminId, now: apr2 })
      if (!saved.ok) throw new Error(saved.code)
      const paid = await payCorrection(w, id, opened.billId, [{ method: i === 1 ? 'credit' : 'cash', amount: saved.grandTotal }], apr2)
      if (!paid.ok) throw new Error(paid.code)
      expect(paid.docNo).toContain('/2526/')
      await checkWorld(w, `FY back ${i}`)
      sequences++
    }
    await w.fx.db.close()
  })

  it('reports how many sequences ran', () => {
    // eslint-disable-next-line no-console
    console.log(`sim.billsPayments: ${sequences} sequences checked; ${knownGhostPoints} sightings of points spent from a cancelled entry`)
    expect(sequences).toBeGreaterThan(300)
  })
})

// ── bugs found, kept as reproductions ───────────────────────────────────────

describe('bugs found by the simulator', () => {
  /*
   * BUG: an earlier link of a correction chain can be corrected again, and the
   * shop then has two standing bills for one sale.
   *
   * A is corrected by B (A cancelled), B is corrected by C (B cancelled). Now
   * `refusedCorrection(A)` looks only for bills with `amended_from = A` that
   * are not cancelled -- B is cancelled, so it finds none and lets A be amended.
   * `replaceOriginal` then sees A is already cancelled, cancels nothing, and the
   * new A' is issued beside C: the goods come off the shelf twice and the
   * customer is charged twice. `correctedTwice` does not see it either, since
   * A' and C hang off different parents.
   *
   * At fault: `refusedCorrection` in services/billing/correctGuards.ts (and the
   * same check in `replaceOriginal`), which should follow the chain forward
   * (any standing descendant of A refuses it), and `correctedTwice` in
   * discrepancies/checks.ts, which should group by chain root.
   */
  it('a bill already corrected twice over cannot be corrected again from the first link', async () => {
    const w = await makeWorld()
    const pen = w.products[0]!.id
    const sale = await sell(w, { lines: [{ p: 0, units: 3, discount: 0 }], customer: null, billDiscount: 0 }, 'cash', dayDate(1))
    if (!sale.done.ok) throw new Error(sale.done.code)
    let current = sale.billId
    for (const units of [2, 1]) {
      const b = await amendBill(w.fx.db, { billId: current, actorId: w.fx.adminId, now: dayDate(2) })
      if (!b.ok) throw new Error(b.code)
      await saveDraft(w.fx.db, { billId: b.billId, registerId: w.fx.seed.registerId, lines: [{ productId: pen, qty: fromUnits(units) }], actorId: w.fx.adminId, now: dayDate(2) })
      const done = await submitBill(w.fx.db, { billId: b.billId, payments: [{ method: 'cash', amount: rupees(100 * units) }], actorId: w.fx.adminId, now: dayDate(2) })
      if (!done.ok) throw new Error(done.code)
      current = b.billId
    }
    // A -> B -> C, and only C stands. Amending A again should be refused.
    const again = await amendBill(w.fx.db, { billId: sale.billId, actorId: w.fx.adminId, now: dayDate(3) })
    if (again.ok) {
      // What happens if it is not: a second standing bill for the same sale.
      await submitBill(w.fx.db, { billId: again.billId, payments: [{ method: 'cash', amount: again.grandTotal }], actorId: w.fx.adminId, now: dayDate(3) })
      const standing = await w.fx.db.query<{ doc_no: string }>(`SELECT doc_no FROM bills WHERE docstatus = 1`)
      expect(standing, 'one sale, one standing bill').toHaveLength(1)
    }
    expect(again).toMatchObject({ ok: false, code: 'ALREADY_CORRECTED' })
  })

  /*
   * Was a bug (fixed 1 Dec): A (₹1,000 cash) earns 10 points; B redeems those
   * 10. Correcting A cancelled A's entry while B's redemption against it stood,
   * and A' earned 10 fresh points -- spent 10 and holding 10 more, from one
   * purchase. `carrySpentPoints` (services/billing/carryPoints.ts) now moves B's
   * redemption onto A''s entry. What does not fit (a correction for less, or to
   * another customer) and a plain cancel stay spent from the cancelled entry,
   * which is the return's rule: the shop forgoes points already spent.
   */
  it('points spent from a bill are not given back again when that bill is corrected', async () => {
    const w = await makeWorld({ loyalty: true })
    const c0 = w.customers[0]!
    const a = await sell(w, { lines: [{ p: 0, units: 10, discount: 0 }], customer: 0, billDiscount: 0 }, 'cash', dayDate(1))
    if (!a.done.ok) throw new Error(a.done.code)
    expect(await pointsAvailable(w, c0, dayDate(1))).toBe(10)
    const b = await createBill(w.fx.db, { registerId: w.fx.seed.registerId, customerId: c0, lines: [{ productId: w.products[0]!.id, qty: fromUnits(1) }], actorId: w.fx.adminId, now: dayDate(2) })
    if (!b.ok) throw new Error(b.code)
    const paidB = await submitBill(w.fx.db, { billId: b.billId, payments: [{ method: 'cash', amount: rupees(90) }], redeemPoints: 10, actorId: w.fx.adminId, now: dayDate(2) })
    if (!paidB.ok) throw new Error(paidB.code)
    expect(await pointsAvailable(w, c0, dayDate(2))).toBe(1)  // 10 - 10 + 1 earned on B's ₹90

    const fix = await amendBill(w.fx.db, { billId: a.billId, actorId: w.fx.adminId, now: dayDate(3) })
    if (!fix.ok) throw new Error(fix.code)
    const done = await submitBill(w.fx.db, { billId: fix.billId, payments: [{ method: 'cash', amount: rupees(1000) }], actorId: w.fx.adminId, now: dayDate(3) })
    if (!done.ok) throw new Error(done.code)
    // One ₹1,000 purchase and one ₹90 one, with 10 points spent: 1 point left, not 11.
    expect(await pointsAvailable(w, c0, dayDate(3))).toBe(1)
  })

  it('a correction for less carries what fits and the shop forgoes the rest, with no drift', async () => {
    const w = await makeWorld({ loyalty: true })
    const c0 = w.customers[0]!
    const a = await sell(w, { lines: [{ p: 0, units: 10, discount: 0 }], customer: 0, billDiscount: 0 }, 'cash', dayDate(1))
    if (!a.done.ok) throw new Error(a.done.code)
    const b = await createBill(w.fx.db, { registerId: w.fx.seed.registerId, customerId: c0, lines: [{ productId: w.products[0]!.id, qty: fromUnits(1) }], actorId: w.fx.adminId, now: dayDate(2) })
    if (!b.ok) throw new Error(b.code)
    const paidB = await submitBill(w.fx.db, { billId: b.billId, payments: [{ method: 'cash', amount: rupees(90) }], redeemPoints: 10, actorId: w.fx.adminId, now: dayDate(2) })
    if (!paidB.ok) throw new Error(paidB.code)

    const fix = await amendBill(w.fx.db, { billId: a.billId, actorId: w.fx.adminId, now: dayDate(3) })
    if (!fix.ok) throw new Error(fix.code)
    const saved = await saveDraft(w.fx.db, { billId: fix.billId, registerId: w.fx.seed.registerId, customerId: c0, lines: [{ productId: w.products[0]!.id, qty: fromUnits(4) }], actorId: w.fx.adminId, now: dayDate(3) })
    expect(saved.ok).toBe(true)
    const done = await submitBill(w.fx.db, { billId: fix.billId, payments: [{ method: 'cash', amount: rupees(400) }], actorId: w.fx.adminId, now: dayDate(3) })
    if (!done.ok) throw new Error(done.code)
    // A' earned 4 and all 4 carry B's spending; the other 6 stay spent from A's cancelled entry.
    expect(done.corrected?.pointsCarried).toBe(4)
    expect(await pointsAvailable(w, c0, dayDate(3))).toBe(1)
    expect(await reconcileLoyalty(w.fx.db)).toEqual([])
    await checkWorld(w, 'correction for less')
  })
})

describe('bugs found by the simulator: stock', () => {
  /*
   * BUG: under the `block` stock policy, one item on two lines is checked line
   * by line, so a bill for more than is on the shelf goes through.
   *
   * 3 on the shelf; a bill of 2 + 2 of the same item. `checkAvailability` in
   * services/stock.ts compares each line's quantity with the stock on hand and
   * never adds up the lines of one product, so both pass and the shelf goes to
   * -1. A correction that adds a line of an item already on the bill does the
   * same. At fault: `checkAvailability` (services/stock.ts), called from
   * `shelfFor` (billing/guards.ts) -- requirements should be summed per product.
   */
  it('refuses a bill whose lines of one item together exceed the shelf', async () => {
    const w = await makeWorld({ block: true, scarce: 3 })
    const sale = await sell(w, { lines: [{ p: 4, units: 2, discount: 0 }, { p: 4, units: 2, discount: 0 }], customer: null, billDiscount: 0 }, 'cash', dayDate(1))
    expect(sale.done).toMatchObject({ ok: false, code: 'INSUFFICIENT_STOCK' })
  })
})

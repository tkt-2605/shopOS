import { describe, it, expect } from 'vitest'
import { rupees, ZERO, type Money } from '../src/money.js'
import { fromUnits } from '../src/quantity.js'
import { createBill, saveDraft, submitBill, amendBill, cancelBill } from '../src/services/billing.js'
import { processReturn, cancelReturn } from '../src/services/returns.js'
import {
  recordPayment, advanceCredit, customerOutstanding, applyAdvance, refundAdvance, cancelPayment,
  recordOpeningBalance, totalOutstandingAll, customerAccount, writeOff,
} from '../src/services/payments.js'
import { archiveCustomer, restoreCustomer } from '../src/services/customers.js'
import { searchCustomers } from '../src/repos/catalog/customers.js'
import { postMovement } from '../src/services/stock.js'
import { findDiscrepancies } from '../src/services/discrepancies.js'
import { freshDb, makeProduct, makeCustomer, type Fixture } from './helpers.js'
import { newId } from '../src/ids.js'
import { openMemoryDatabase } from '../src/db/node-driver.js'
import Database from 'better-sqlite3'

/*
 * A simulation of the khata: credit sales, receipts, advances, refunds,
 * returns, opening balances, write-offs, archiving, and editing issued bills,
 * run forwards and backwards in seeded random orders over several customers,
 * with the shop's money held to itself after every single step.
 */

// ── seeded PRNG (mulberry32) ────────────────────────────────────────────────
function prng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!,
    chance: (p: number) => next() < p,
  }
}
type Rng = ReturnType<typeof prng>

// ── world ───────────────────────────────────────────────────────────────────
interface World {
  fx: Fixture
  products: string[]
  customers: string[]
  clock: Date
  baseline: string[]
  log: string[]
}

/*
 * Migrating a fresh database is a good part of what a world costs, so one is
 * built once, serialized, and each world opens an in-memory copy of it.
 * (`NodeDriver.db` is private to TypeScript only; the copy swaps it.)
 */
let template: { image: Buffer; fx: Fixture; products: string[]; customers: string[]; baseline: string[] } | null = null

async function buildTemplate() {
  const fx = await freshDb()
  const pen = await makeProduct(fx.db, { name: 'Pen', baseRate: rupees(100), taxRateBp: 0 })
  const ink = await makeProduct(fx.db, { name: 'Ink', baseRate: 5937, taxRateBp: 1800 })
  await fx.db.transaction(async (tx) => {
    for (const p of [pen, ink]) {
      await postMovement(tx, {
        productId: p, qtyChange: fromUnits(100000), unitCost: rupees(10),
        voucherType: 'opening', voucherId: newId(), postingDate: '2026-01-01',
      })
    }
  })
  const customers: string[] = []
  for (let i = 0; i < 4; i++) customers.push(await makeCustomer(fx.db, `Cust ${String.fromCharCode(65 + i)}`))
  const w: World = { fx, products: [pen, ink], customers, clock: new Date(), baseline: [], log: [] }
  const baseline = await discrepancyDetails(w)
  const image = (fx.db as unknown as { db: { serialize(): Buffer } }).db.serialize()
  await fx.db.close()
  return { image, fx, products: [pen, ink], customers, baseline }
}

async function makeWorld(nCustomers = 4): Promise<World> {
  template ??= await buildTemplate()
  const db = openMemoryDatabase()
  const holder = db as unknown as { db: { close(): void } }
  holder.db.close()
  const copy = new Database(template.image)
  copy.pragma('foreign_keys = ON')
  ;(db as unknown as { db: unknown }).db = copy
  return {
    fx: { ...template.fx, db }, products: template.products, customers: template.customers.slice(0, nCustomers),
    clock: new Date('2026-06-01T10:00:00'), baseline: template.baseline, log: [],
  }
}

function tick(w: World, rng?: Rng): Date {
  const mins = rng && rng.chance(0.1) ? 60 * 24 : 3
  w.clock = new Date(w.clock.getTime() + mins * 60_000)
  return w.clock
}

async function discrepancyDetails(w: World): Promise<string[]> {
  /* `over_credit_limit` is the counter's own report of a limit passed, which
     cancelling a receipt or a return can legitimately do; asserted separately. */
  /* And the known false "paid twice" on an opening balance (repro below),
     so the simulation can go on looking past it. */
  return (await findDiscrepancies(w.fx.db))
    .filter((d) => d.kind !== 'over_credit_limit')
    .filter((d) => !(d.kind === 'paid_twice' && d.detail.includes('had ₹0.00 on account')))
    .map((d) => d.detail).sort()
}

// ── the invariant, after every step ─────────────────────────────────────────
interface Figures { outstanding: number; advance: number; gl: number; closing: number; statementAdvance: number }

async function figures(w: World, c: string): Promise<Figures> {
  const db = w.fx.db
  const outstanding = await customerOutstanding(db, c)
  const advance = (await advanceCredit(db, c)).amount
  const [gl] = await db.query<{ bal: number }>(
    `SELECT COALESCE(SUM(debit) - SUM(credit), 0) AS bal FROM gl_entries WHERE party_type = 'customer' AND party_id = ?`, [c])
  const acct = await customerAccount(db, c)
  return { outstanding, advance, gl: gl!.bal, closing: acct.closingBalance, statementAdvance: acct.advance }
}

export const timing = { disc: 0, inv: 0 }
async function invariant(w: World, where: string): Promise<void> {
  const t00 = performance.now()
  try { await invariantInner(w, where) } finally { timing.inv += performance.now() - t00 }
}
async function invariantInner(w: World, where: string): Promise<void> {
  const db = w.fx.db
  const say = (what: string) => `${what} -- after ${where}\n  log: ${w.log.slice(-12).join(' | ')}`
  const listed = new Map((await searchCustomers(db, '', 500, { includeArchived: true })).map((r) => [r.id, r]))
  const archived = new Set((await db.query<{ id: string }>(
    `SELECT id FROM customers WHERE deleted_at IS NOT NULL`)).map((r) => r.id))
  let positive = 0
  for (const c of w.customers) {
    const f = await figures(w, c)
    expect(f.outstanding, say(`outstanding >= 0 for ${c}`)).toBeGreaterThanOrEqual(0)
    expect(f.advance, say(`advance >= 0 for ${c}`)).toBeGreaterThanOrEqual(0)
    expect(f.outstanding - f.advance, say(`outstanding - advance = party GL for ${c} ${JSON.stringify(f)}`)).toBe(f.gl)
    // The statement's closing balance, exactly (the credit-first cash return was fixed 30 Nov).
    expect(f.closing, say(`statement closing = outstanding - advance for ${c} ${JSON.stringify(f)}`)).toBe(f.outstanding - f.advance)
    expect(f.statementAdvance, say('statement advance')).toBe(f.advance)
    const row = listed.get(c)
    expect(row, say('listed')).toBeTruthy()
    expect(row!.outstanding, say(`searchCustomers outstanding for ${c}`)).toBe(f.outstanding)
    expect(row!.advance, say(`searchCustomers advance for ${c}`)).toBe(f.advance)
    if (!archived.has(c) && f.outstanding > 0) positive += f.outstanding
  }
  expect((await totalOutstandingAll(db)).total, say('totalOutstandingAll')).toBe(positive)

  const overPaid = await db.query<{ id: string; amount: number; spent: number }>(
    `SELECT p.id, p.amount, SUM(a.amount) AS spent FROM payment_entries p
       JOIN payment_allocations a ON a.payment_id = p.id
       JOIN bills b ON b.id = a.bill_id AND b.docstatus <> 2
      WHERE p.docstatus = 1 GROUP BY p.id HAVING SUM(a.amount) > p.amount`)
  expect(overPaid, say('payment allocated beyond its amount')).toEqual([])
  const overSettled = await db.query<{ id: string }>(
    `SELECT b.id, b.credit_total, SUM(a.amount) AS got FROM bills b
       JOIN payment_allocations a ON a.bill_id = b.id
       JOIN payment_entries p ON p.id = a.payment_id AND p.docstatus = 1
      WHERE b.docstatus = 1 GROUP BY b.id HAVING SUM(a.amount) > b.credit_total`)
  expect(overSettled, say('bill allocated beyond its credit_total')).toEqual([])

  const [books] = await db.query<{ off: number }>(`SELECT COALESCE(SUM(debit) - SUM(credit), 0) AS off FROM gl_entries`)
  expect(books!.off, say('books balance')).toBe(0)
  const t0 = performance.now()
  const now = await discrepancyDetails(w)
  timing.disc += performance.now() - t0
  expect(now, say(`discrepancies: new ${JSON.stringify(now.filter((d) => !w.baseline.includes(d)))}`)).toEqual(w.baseline)
}

// ── actions ─────────────────────────────────────────────────────────────────
type Tender = 'credit' | 'cash' | 'mix'

async function sell(w: World, customerId: string | null, lines: [number, number][], how: Tender, now = tick(w)) {
  const db = w.fx.db
  const draft = await createBill(db, {
    registerId: w.fx.seed.registerId,
    ...(customerId ? { customerId } : {}),
    lines: lines.map(([p, u]) => ({ productId: w.products[p]!, qty: fromUnits(u) })),
    actorId: w.fx.adminId, now,
  })
  if (!draft.ok) throw new Error(`createBill ${draft.code}`)
  const done = await submitBill(db, {
    billId: draft.billId, payments: tenders(draft.grandTotal, how), actorId: w.fx.adminId, now,
  })
  return { ...done, billId: draft.billId, grandTotal: draft.grandTotal }
}

function tenders(total: Money, how: Tender): { method: 'cash' | 'credit'; amount: Money }[] {
  if (how === 'cash') return [{ method: 'cash', amount: total }]
  if (how === 'credit') return [{ method: 'credit', amount: total }]
  const cash = Math.floor(total / 3) as Money
  return cash > 0
    ? [{ method: 'cash', amount: cash }, { method: 'credit', amount: (total - cash) as Money }]
    : [{ method: 'credit', amount: total }]
}

/** Opens a correction and saves it with new lines and customer, as the counter does. */
async function openCorrection(w: World, billId: string, customerId: string | null, lines: [number, number][]) {
  const db = w.fx.db
  const now = tick(w)
  const opened = await amendBill(db, { billId, actorId: w.fx.adminId, now })
  if (!opened.ok) return opened
  const saved = await saveDraft(db, {
    billId: opened.billId, registerId: w.fx.seed.registerId, customerId,
    lines: lines.map(([p, u]) => ({ productId: w.products[p]!, qty: fromUnits(u) })),
    actorId: w.fx.adminId, now,
  })
  if (!saved.ok) throw new Error(`saveDraft ${saved.code}`)
  return { ok: true as const, draftId: opened.billId, grandTotal: saved.grandTotal }
}

async function payDraft(w: World, draftId: string, total: Money, how: Tender) {
  return submitBill(w.fx.db, { billId: draftId, payments: tenders(total, how), actorId: w.fx.adminId, now: tick(w) })
}

async function correctNow(w: World, billId: string, customerId: string | null, lines: [number, number][], how: Tender) {
  const o = await openCorrection(w, billId, customerId, lines)
  if (!o.ok) return o
  return payDraft(w, o.draftId, o.grandTotal, customerId ? how : 'cash')
}

const pay = (w: World, customerId: string, amount: number, allocations?: { billId: string; amount: Money }[]) =>
  recordPayment(w.fx.db, {
    customerId, amount: amount as Money, method: 'cash', actorId: w.fx.adminId, now: tick(w),
    ...(allocations ? { allocations } : {}),
  })

async function billItems(w: World, billId: string) {
  return w.fx.db.query<{ id: string; qty: number; returned_qty: number }>(
    'SELECT id, qty, returned_qty FROM bill_items WHERE bill_id = ? ORDER BY idx', [billId])
}

async function returnUnits(w: World, billId: string, units: number, method: 'cash' | 'credit', line = 0) {
  const items = await billItems(w, billId)
  return processReturn(w.fx.db, {
    billId, lines: [{ billItemId: items[line]!.id, qty: fromUnits(units) }], refundMethod: method,
    actorId: w.fx.adminId, now: tick(w),
  })
}

/**
 * Whether undoing this receipt would take back money already handed out of
 * the advance -- the known bug A below. The simulation steps round it.
 */
async function strandsARefund(w: World, customerId: string, paymentId: string): Promise<boolean> {
  const [row] = await w.fx.db.query<{ held: number }>(
    `SELECT COALESCE((SELECT SUM(MAX(0, p.amount - COALESCE((SELECT SUM(pa.amount) FROM payment_allocations pa
                JOIN bills b ON b.id = pa.bill_id AND b.docstatus <> 2 WHERE pa.payment_id = p.id), 0)))
              FROM payment_entries p WHERE p.customer_id = ? AND p.docstatus = 1 AND p.direction = 'in' AND p.id <> ?), 0)
          - COALESCE((SELECT SUM(amount) FROM payment_entries WHERE customer_id = ? AND docstatus = 1 AND direction = 'out'), 0) AS held`,
    [customerId, paymentId, customerId])
  return row!.held < 0
}

async function paymentsOf(w: World, customerId: string) {
  return w.fx.db.query<{ id: string; direction: string; amount: number; reference: string | null }>(
    `SELECT id, direction, amount, reference FROM payment_entries p
      WHERE customer_id = ? AND docstatus = 1
        AND NOT EXISTS (SELECT 1 FROM sales_returns r WHERE r.credit_note_id = p.id)
      ORDER BY created_at, doc_no`, [customerId])
}

// ── deterministic families ──────────────────────────────────────────────────
describe('credit: the khata held to itself, step by step', () => {
  it('credit sales, receipts auto and explicit, over-payment, apply, refund, cancel -- in every order of undo', async () => {
    /* Each order of undoing three things, after each of a few set-ups. */
    const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]
    let sequences = 0
    for (const order of orders) {
      for (const over of [0, 150, 1000]) {
        const w = await makeWorld(2)
        const [a] = w.customers
        const b1 = await sell(w, a!, [[0, 3]], 'credit')
        const b2 = await sell(w, a!, [[1, 2]], 'mix')
        await invariant(w, 'sales')
        const owed = await customerOutstanding(w.fx.db, a!)
        const p1 = await pay(w, a!, owed + over)
        if (!p1.ok) throw new Error(p1.code)
        await invariant(w, 'pay')
        const b3 = await sell(w, a!, [[0, 1]], 'credit')
        const applied = await applyAdvance(w.fx.db, { customerId: a!, actorId: w.fx.adminId })
        await invariant(w, `apply ${applied.ok}`)
        const held = (await advanceCredit(w.fx.db, a!)).amount
        let refundId: string | null = null
        if (held > 0) {
          const r = await refundAdvance(w.fx.db, { customerId: a!, amount: held, method: 'cash', actorId: w.fx.adminId, now: tick(w) })
          if (r.ok) refundId = r.paymentId
          await invariant(w, 'refund')
        }
        const p2 = await pay(w, a!, 50, [{ billId: b3.billId, amount: rupees(0.5) }])
        await invariant(w, 'explicit pay')
        const undo = [
          async () => { await cancelPayment(w.fx.db, { paymentId: p1.paymentId, actorId: w.fx.adminId }) },
          async () => { if (refundId) await cancelPayment(w.fx.db, { paymentId: refundId, actorId: w.fx.adminId }) },
          async () => { if (p2.ok) await cancelPayment(w.fx.db, { paymentId: p2.paymentId, actorId: w.fx.adminId }) },
        ]
        for (const i of order) {
          await undo[i]!()
          w.log.push(`undo ${i}`)
          await invariant(w, `undo ${i} (order ${order}, over ${over})`)
        }
        void b1; void b2
        sequences++
        await w.fx.db.close()
      }
    }
    expect(sequences).toBe(18)
  }, 60_000)
})

describe('known bugs, kept as minimal repros', () => {
  it('a receipt whose advance was refunded cannot be cancelled (fixed 30 Nov)', async () => {
    /* Was: pay 500 with nothing owed (advance 500), refund the 500 in cash,
       then cancel the 500 receipt -- advanceCredit clamped the -500 to 0 while
       the customer's ledger showed +500 owed, invisible on every khata screen.
       cancelPayment now refuses with ADVANCE_REFUNDED: cancel the refund first. */
    const w = await makeWorld(1)
    const [a] = w.customers
    const p = await pay(w, a!, 50000)
    if (!p.ok) throw new Error(p.code)
    const r = await refundAdvance(w.fx.db, { customerId: a!, amount: rupees(500), method: 'cash', actorId: w.fx.adminId, now: tick(w) })
    expect(r.ok).toBe(true)
    const c = await cancelPayment(w.fx.db, { paymentId: p.paymentId, actorId: w.fx.adminId })
    expect(c).toMatchObject({ ok: false, code: 'ADVANCE_REFUNDED', refunded: rupees(500) })
    await invariant(w, 'refused cancel of a refunded receipt')
    if (!r.ok) throw new Error(r.code)
    expect((await cancelPayment(w.fx.db, { paymentId: r.paymentId, actorId: w.fx.adminId })).ok).toBe(true)
    expect((await cancelPayment(w.fx.db, { paymentId: p.paymentId, actorId: w.fx.adminId })).ok).toBe(true)
    await invariant(w, 'refund cancelled, then the receipt')
  })
})

describe('known bugs, more', () => {
  it('a cash return on a bill still owing on credit counts only what came off the account (fixed 30 Nov)', async () => {
    /* creditFirst: a 300 credit bill returned whole for cash with nothing paid
       puts 300 on the account by credit note and hands nothing back... use a
       mix so part goes back by hand: 1/3 cash, 2/3 credit, returned whole for
       cash -> 2/3 off the account, 1/3 back in cash. The books and the khata
       are right (owes 0); customerAccount credits the whole refund_total
       because the return has a credit_note_id, so the closing balance reads
       -1/3 of the bill: the statement says the shop owes the customer money. */
    const w = await makeWorld(1)
    const [a] = w.customers
    const sale = await sell(w, a!, [[0, 3]], 'mix') // 100 cash + 200 credit
    if (!sale.ok) throw new Error(sale.code)
    const back = await returnUnits(w, sale.billId, 3, 'cash')
    if (!back.ok) throw new Error(back.code)
    expect([back.refundToAccount, back.refundCash]).toEqual([rupees(200), rupees(100)])
    expect(await customerOutstanding(w.fx.db, a!)).toBe(ZERO)
    expect((await customerAccount(w.fx.db, a!)).closingBalance).toBe(0) // actual: -10000
  })

  it('an opening balance paid off in two receipts is not reported as paid twice (fixed 30 Nov)', async () => {
    /* paidTwice measures "owed" from bill_payments method='credit', and an
       opening-balance bill (kind 'opening') has no bill_payments at all, so
       any opening balance settled by two receipts shows on the problems page
       as "had 0.00 on account; X was recorded against it" -- and tells the
       owner to press Cancel payment on one of two genuine receipts. */
    const w = await makeWorld(1)
    const [a] = w.customers
    const ob = await recordOpeningBalance(w.fx.db, {
      customerId: a!, amount: rupees(500), asOf: '2026-05-31', registerId: w.fx.seed.registerId, actorId: w.fx.adminId, now: tick(w),
    })
    expect(ob.ok).toBe(true)
    await pay(w, a!, 20000)
    await pay(w, a!, 30000)
    expect(await customerOutstanding(w.fx.db, a!)).toBe(ZERO)
    expect((await findDiscrepancies(w.fx.db)).filter((d) => d.kind === 'paid_twice')).toEqual([])
  })
})

describe('known bugs: editing a bill on the khata', () => {
  it('a hard credit limit allows an edit up that leaves the customer inside it (fixed 30 Nov)', async () => {
    /* Limit 500, bill 400 on credit, 300 paid: owes 100. Edited to 600 the
       customer would owe 300 (the 300 paid is set against the correction).
       submitBill asks refusedOnCredit after replaceOriginal has cancelled the
       original but before settleFromOriginal re-applies what was paid, so it
       measures 0 + 600 against 500 and refuses: CREDIT_LIMIT_EXCEEDED,
       projected 600. (billing/submit.ts: the refusedOnCredit call does not net
       the money the correction is about to take over.) */
    const w = await makeWorld(1)
    const [a] = w.customers
    await w.fx.db.execute(`UPDATE customers SET credit_enforcement = 'hard', credit_limit = ? WHERE id = ?`, [rupees(500), a!])
    const sale = await sell(w, a!, [[0, 4]], 'credit')
    expect(sale.ok).toBe(true)
    await pay(w, a!, rupees(300))
    const r = await correctNow(w, sale.billId, a!, [[0, 6]], 'credit')
    expect(r.ok).toBe(true) // actual: CREDIT_LIMIT_EXCEEDED, projected 60000
    expect(await customerOutstanding(w.fx.db, a!)).toBe(rupees(300))
  })

  it('a written-off bill cannot be edited until the write-off is cancelled, so it never becomes refundable money', async () => {
    /* A 500 credit bill written off in full; then edited (same goods, paid at
       the counter this time -- or moved to another customer). Cancelling the
       original frees every allocation to it, the write-off's too, and
       advanceCredit counts the write-off receipt (method 'adjustment',
       reference 'Written off') as 500 of the customer's money. refundAdvance
       then hands 500 out of the drawer for a debt the shop gave up on.
       (payments/advance.ts advanceCredit; billing/correct.ts.) */
    const w = await makeWorld(1)
    const [a] = w.customers
    const sale = await sell(w, a!, [[0, 5]], 'credit')
    const wo = await writeOff(w.fx.db, { customerId: a!, amount: rupees(500), reason: 'gone', actorId: w.fx.adminId, now: tick(w) })
    expect(wo.ok).toBe(true)
    /* Fixed 30 Nov: refused (HAS_WRITE_OFF, `billing/correctGuards.ts`). */
    const r = await correctNow(w, sale.billId, a!, [[0, 5]], 'cash')
    expect(r).toMatchObject({ ok: false, code: 'HAS_WRITE_OFF' })
    expect((await advanceCredit(w.fx.db, a!)).amount).toBe(ZERO)
    const out = await refundAdvance(w.fx.db, { customerId: a!, amount: rupees(500), method: 'cash', actorId: w.fx.adminId, now: tick(w) })
    expect(out.ok).toBe(false)
  })

  it('an archived customer who comes to owe again is back on the lists and in the total (fixed 30 Nov)', async () => {
    /* archiveCustomer refuses while they owe, but nothing stops them owing
       afterwards: cancelling the receipt that settled them (or a credit sale
       by id, or a return cancelled) puts the debt back, and searchCustomers
       and totalOutstandingAll both skip deleted_at rows. Archiving while
       holding an advance is allowed too, hiding money the shop owes them.
       (services/customers.ts archiveCustomer; cancelPayment and submitBill do
       not look at deleted_at.) */
    const w = await makeWorld(1)
    const [a] = w.customers
    await sell(w, a!, [[0, 5]], 'credit')
    const p = await pay(w, a!, rupees(500))
    expect(await archiveCustomer(w.fx.db, { actorId: w.fx.adminId }, a!)).toEqual({ ok: true })
    if (p.ok) await cancelPayment(w.fx.db, { paymentId: p.paymentId, actorId: w.fx.adminId })
    expect(await customerOutstanding(w.fx.db, a!)).toBe(rupees(500))
    expect((await totalOutstandingAll(w.fx.db)).total).toBe(rupees(500)) // actual: 0
  })

  it('a write-off for more than is owed is refused (fixed 30 Nov)', async () => {
    /* writeOff hands its amount straight to recordPayment (method
       'adjustment'), which allocates what is owed and leaves the rest
       unallocated -- and an unallocated receipt is an advance. Owed 100,
       "written off" 500: the customer now holds 400 the shop never took, and
       refundAdvance pays it out of the drawer. (payments/khata.ts writeOff
       has no amount <= outstanding check, with or without billId the
       unallocated part is kept.) */
    const w = await makeWorld(1)
    const [a] = w.customers
    await sell(w, a!, [[0, 1]], 'credit')
    const wo = await writeOff(w.fx.db, { customerId: a!, amount: rupees(500), reason: 'typo', actorId: w.fx.adminId, now: tick(w) })
    expect(wo.ok).toBe(false) // actual: ok, unallocated 40000
    expect((await advanceCredit(w.fx.db, a!)).amount).toBe(ZERO) // actual: 40000
  })

  it('an opening balance cannot be edited as a bill: refused cleanly', async () => {
    const w = await makeWorld(1)
    const [a] = w.customers
    const ob = await recordOpeningBalance(w.fx.db, {
      customerId: a!, amount: rupees(500), asOf: '2026-05-31', registerId: w.fx.seed.registerId, actorId: w.fx.adminId, now: tick(w),
    })
    if (!ob.ok || ob.direction !== 'owed') throw new Error('opening')
    await pay(w, a!, rupees(200))
    const r = await amendBill(w.fx.db, { billId: ob.billId, actorId: w.fx.adminId, now: tick(w) })
    expect(r).toMatchObject({ ok: false, code: 'NO_LINES' })
    await invariant(w, 'opening refused')
  })
})

// ── corrections on the khata: a matrix, with what follows in seeded orders ──
type Paid = 'none' | 'part' | 'full' | 'over'
type Edit = 'up' | 'same' | 'down' | 'cash'
type Target = 'same' | 'other' | 'walk-in'

async function correctionCase(paid: Paid, edit: Edit, target: Target, seed: number): Promise<number> {
  const w = await makeWorld(3)
  const rng = prng(seed)
  const db = w.fx.db
  const [a, b] = w.customers as [string, string, string]
  let steps = 0
  const check = async (what: string) => { w.log.push(what); steps++; await invariant(w, `${paid}/${edit}/${target}: ${what}`) }

  // Something else on A's account, so the edited bill is not the only one.
  await sell(w, a, [[1, 1]], 'credit')
  const sale = await sell(w, a, [[0, 5]], 'credit') // 500 on credit
  if (!sale.ok) throw new Error(sale.code)
  await check('sales')
  const receipts: string[] = []
  const amount = { none: 0, part: 20000, full: 50000, over: 80000 }[paid]
  if (amount > 0) {
    const r = await pay(w, a, amount, [{ billId: sale.billId, amount: Math.min(amount, 50000) as Money }])
    if (!r.ok) throw new Error(r.code)
    receipts.push(r.paymentId)
    await check(`paid ${amount}`)
  }
  const paidOnBill = Math.min(amount, 50000)
  const advBefore = (await advanceCredit(db, a)).amount
  const outBefore = await customerOutstanding(db, a)

  const units = { up: 7, same: 5, down: 2, cash: 3 }[edit]
  const to = target === 'same' ? a : target === 'other' ? b : null
  const how: Tender = edit === 'cash' || to === null ? 'cash' : rng.pick(['credit', 'credit', 'mix'] as const)
  const opened = await openCorrection(w, sale.billId, to, [[0, units]])
  if (!opened.ok) throw new Error(opened.code)
  // Sometimes a payment comes in against the original while the draft is open.
  let extra = 0
  if (rng.chance(0.5) && paidOnBill < 50000) {
    extra = Math.min(5000, 50000 - paidOnBill)
    const r = await pay(w, a, extra, [{ billId: sale.billId, amount: extra as Money }])
    if (!r.ok) throw new Error(r.code)
    receipts.push(r.paymentId)
    await check('paid while the draft is open')
  }
  const done = await payDraft(w, opened.draftId, opened.grandTotal, how)
  if (!done.ok) throw new Error(`correction ${done.code}`)
  await check(`corrected ${edit} to ${target} by ${how}`)

  // What it should come to.
  const newCredit = tenders(opened.grandTotal, how).filter((t) => t.method === 'credit').reduce((x, t) => x + t.amount, 0)
  const freed = paidOnBill + extra
  const otherOut = outBefore - (50000 - paidOnBill)
  if (to === a) {
    const applied = Math.min(freed, newCredit)
    expect(done.corrected?.applied, 'applied').toBe(applied)
    expect(await customerOutstanding(db, a), 'A owes').toBe(otherOut + newCredit - applied)
    expect((await advanceCredit(db, a)).amount, 'A holds').toBe(advBefore + freed - applied)
  } else {
    expect(done.corrected?.applied, 'applied elsewhere').toBe(0)
    expect(await customerOutstanding(db, a), 'A owes').toBe(otherOut)
    expect((await advanceCredit(db, a)).amount, 'A holds').toBe(advBefore + freed)
    if (to === b) expect(await customerOutstanding(db, b), 'B owes').toBe(newCredit)
  }

  // Then, in a seeded order: edit again, a return, apply, refund, and undo each receipt.
  let current = done.billId
  const tail: (() => Promise<string>)[] = [
    async () => {
      const again = await correctNow(w, current, to, [[0, rng.int(1, 8)]], to ? rng.pick(['credit', 'mix', 'cash'] as const) : 'cash')
      if (again.ok) current = again.billId
      return `edit again ${again.ok ? 'ok' : again.code}`
    },
    async () => {
      const r = await returnUnits(w, current, 1, rng.pick(['cash', 'credit'] as const))
      return `return ${r.ok ? 'ok' : r.code}`
    },
    async () => `apply ${(await applyAdvance(db, { customerId: a, actorId: w.fx.adminId })).ok}`,
    async () => {
      const held = (await advanceCredit(db, a)).amount
      if (held <= 0) return 'refund none'
      const r = await refundAdvance(db, { customerId: a, amount: Math.ceil(held / 2) as Money, method: 'cash', actorId: w.fx.adminId, now: tick(w) })
      return `refund ${r.ok}`
    },
    ...receipts.map((id) => async () => {
      if (await strandsARefund(w, a, id)) return 'cancel receipt skipped-bugA'
      return `cancel receipt ${(await cancelPayment(db, { paymentId: id, actorId: w.fx.adminId })).ok}`
    }),
  ]
  for (let i = tail.length - 1; i > 0; i--) {
    const j = rng.int(0, i)
    const t = tail[i]!; tail[i] = tail[j]!; tail[j] = t
  }
  for (const t of tail) await check(await t())
  await db.close()
  return steps
}

describe('credit: editing bills on the khata, every combination', () => {
  it('unpaid, part-paid, fully paid, over-paid; edited up, same, down, to cash; same customer, another, walk-in', async () => {
    let cases = 0
    let steps = 0
    let seed = 1000
    for (const paid of ['none', 'part', 'full', 'over'] as const) {
      for (const edit of ['up', 'same', 'down', 'cash'] as const) {
        for (const target of ['same', 'other', 'walk-in'] as const) {
          steps += await correctionCase(paid, edit, target, seed++)
          cases++
        }
      }
    }
    expect(cases).toBe(48)
    expect(steps).toBeGreaterThan(300)
  }, 60_000)
})

// ── random simulation ───────────────────────────────────────────────────────
interface Sim {
  w: World
  rng: Rng
  /** Open correction drafts: draft id → the original and who it is for. */
  pending: Map<string, { orig: string; customerId: string | null; total: Money }>
  counts: Record<string, number>
}

async function submittedBills(w: World, opts: { customer?: string; credit?: boolean; notOpening?: boolean } = {}) {
  return w.fx.db.query<{ id: string; customer_id: string | null; credit_total: number; kind: string }>(
    `SELECT id, customer_id, credit_total, kind FROM bills WHERE docstatus = 1
       ${opts.customer ? 'AND customer_id = ?' : ''} ${opts.credit ? 'AND credit_total > 0' : ''}
       ${opts.notOpening ? "AND kind <> 'opening'" : ''} ORDER BY created_at`,
    opts.customer ? [opts.customer] : [])
}

function randomLines(rng: Rng): [number, number][] {
  const lines: [number, number][] = [[rng.int(0, 1), rng.int(1, 6)]]
  if (rng.chance(0.3)) lines.push([lines[0]![0] === 0 ? 1 : 0, rng.int(1, 3)])
  return lines
}

/** After credit was given: a hard limit is never passed by a sale or an edit. */
async function limitBreached(w: World, customerId: string): Promise<string> {
  const [c] = await w.fx.db.query<{ credit_enforcement: string; credit_limit: number }>(
    'SELECT credit_enforcement, credit_limit FROM customers WHERE id = ?', [customerId])
  if (c!.credit_enforcement !== 'hard') return ''
  const owed = await customerOutstanding(w.fx.db, customerId)
  return owed > c!.credit_limit ? ` LIMIT-BREACH owes ${owed} limit ${c!.credit_limit}` : ''
}

async function step(s: Sim): Promise<string> {
  const { w, rng } = s
  const db = w.fx.db
  const cust = rng.pick(w.customers)
  const roll = rng.int(0, 99)

  if (roll < 18) {
    const how = rng.pick(['credit', 'credit', 'mix', 'cash'] as const)
    const r = await sell(w, cust, randomLines(rng), how)
    return `sell ${how} ${r.ok ? 'ok' : r.code}${r.ok && how !== 'cash' ? await limitBreached(w, cust) : ''}`
  }
  if (roll < 30) {
    const owed = await customerOutstanding(db, cust)
    const amount = rng.chance(0.3) ? rng.int(1, 200000) : Math.max(1, owed + rng.pick([-5000, -1, 0, 0, 1, 7700]))
    const r = await pay(w, cust, amount)
    return `pay ${amount} ${r.ok ? 'ok' : r.code}`
  }
  if (roll < 36) {
    const open = await submittedBills(w, { customer: cust, credit: true })
    if (open.length === 0) return 'pay-explicit none'
    const bill = rng.pick(open)
    const amt = rng.int(1, Math.max(1, bill.credit_total))
    const r = await pay(w, cust, amt + (rng.chance(0.3) ? rng.int(0, 5000) : 0), [{ billId: bill.id, amount: amt as Money }])
    return `pay-explicit ${r.ok ? 'ok' : r.code}`
  }
  if (roll < 42) {
    const r = await applyAdvance(db, { customerId: cust, actorId: w.fx.adminId, now: tick(w) })
    return `apply ${r.ok ? r.applied : r.code}`
  }
  if (roll < 47) {
    const held = (await advanceCredit(db, cust)).amount
    const amount = rng.chance(0.2) ? held + 100 : Math.max(1, rng.int(1, Math.max(1, held)))
    const r = await refundAdvance(db, { customerId: cust, amount: amount as Money, method: 'cash', actorId: w.fx.adminId, now: tick(w) })
    return `refund ${amount}/${held} ${r.ok ? 'ok' : r.code}`
  }
  if (roll < 55) {
    const ps = await paymentsOf(w, cust)
    if (ps.length === 0) return 'cancel-pay none'
    const p = rng.pick(ps)
    if (p.direction === 'in' && await strandsARefund(w, cust, p.id)) return 'cancel-pay skipped-bugA'
    const r = await cancelPayment(db, { paymentId: p.id, actorId: w.fx.adminId, now: tick(w) })
    return `cancel-pay ${p.direction} ${p.amount} ${r.ok ? 'ok' : r.code}`
  }
  if (roll < 63) {
    const bills = await submittedBills(w, { notOpening: true })
    if (bills.length === 0) return 'return none'
    const bill = rng.pick(bills)
    const items = await billItems(w, bill.id)
    const li = rng.int(0, items.length - 1)
    const left = (items[li]!.qty - items[li]!.returned_qty) / 10000
    if (left < 1) return 'return nothing-left'
    const method = rng.pick(['cash', 'credit'] as const)
    const r = await returnUnits(w, bill.id, rng.int(1, left), method, li)
    return `return ${method} ${r.ok ? `ok acct=${r.refundToAccount} back=${r.refundCash}` : r.code}`
  }
  if (roll < 67) {
    const rets = await db.query<{ id: string; credit_note_id: string | null; customer_id: string | null }>(
      `SELECT r.id, r.credit_note_id, b.customer_id FROM sales_returns r JOIN bills b ON b.id = r.bill_id WHERE r.docstatus = 1`)
    if (rets.length === 0) return 'cancel-return none'
    const ret = rng.pick(rets)
    if (ret.credit_note_id && ret.customer_id && await strandsARefund(w, ret.customer_id, ret.credit_note_id)) return 'cancel-return skipped-bugA'
    const r = await cancelReturn(db, { returnId: ret.id, actorId: w.fx.adminId, now: tick(w) })
    return `cancel-return ${r.ok ? 'ok' : r.code}`
  }
  if (roll < 80) {
    // Edit an issued bill: now, or leave it open for later.
    const bills = await submittedBills(w, { notOpening: true })
    if (bills.length === 0) return 'edit none'
    const bill = rng.pick(bills)
    const to = rng.chance(0.7) ? bill.customer_id : rng.chance(0.8) ? rng.pick(w.customers) : null
    const how = rng.pick(['credit', 'credit', 'mix', 'cash'] as const)
    if (rng.chance(0.35)) {
      const o = await openCorrection(w, bill.id, to, randomLines(rng))
      if (o.ok) s.pending.set(o.draftId, { orig: bill.id, customerId: to, total: o.grandTotal })
      return `edit-open ${o.ok ? 'ok' : o.code}`
    }
    const r = await correctNow(w, bill.id, to, randomLines(rng), how)
    if (r.ok && to) { const b = await limitBreached(w, to); if (b) return b }
    return `edit ${to === bill.customer_id ? 'same' : to ? 'other' : 'walk-in'} ${how} ${r.ok ? `ok applied=${'corrected' in r ? r.corrected?.applied : '-'}` : r.code}`
  }
  if (roll < 85) {
    if (s.pending.size === 0) return 'edit-pay none'
    const [id, d] = rng.pick([...s.pending])
    s.pending.delete(id)
    const r = await payDraft(w, id, d.total, d.customerId ? rng.pick(['credit', 'mix', 'cash'] as const) : 'cash')
    if (r.ok && d.customerId) { const b = await limitBreached(w, d.customerId); if (b) return b }
    return `edit-pay ${r.ok ? `ok applied=${r.corrected?.applied}` : r.code}`
  }
  if (roll < 88) {
    const amount = rng.pick([1, -1]) * rng.int(100, 90000)
    const r = await recordOpeningBalance(db, {
      customerId: cust, amount: amount as Money, asOf: '2026-05-31', registerId: w.fx.seed.registerId,
      actorId: w.fx.adminId, now: tick(w),
    })
    return `opening ${amount} ${r.ok ? 'ok' : r.code}`
  }
  if (roll < 91) {
    const open = await submittedBills(w, { customer: cust, credit: true })
    const owed = await customerOutstanding(db, cust)
    if (owed <= 0 || open.length === 0) return 'writeoff none'
    const r = await writeOff(db, { customerId: cust, amount: rng.int(1, owed) as Money, reason: 'sim', actorId: w.fx.adminId, now: tick(w) })
    return `writeoff ${r.ok ? 'ok' : r.code}`
  }
  if (roll < 94) {
    const bills = await submittedBills(w)
    if (bills.length === 0) return 'cancel-bill none'
    const r = await cancelBill(db, { billId: rng.pick(bills).id, actorId: w.fx.adminId, now: tick(w) })
    return `cancel-bill ${r.ok ? 'ok' : r.code}`
  }
  if (roll < 97) {
    const r = await archiveCustomer(db, { actorId: w.fx.adminId }, cust)
    return `archive ${r.ok ? 'ok' : r.code}`
  }
  await restoreCustomer(db, { actorId: w.fx.adminId }, cust)
  return 'restore'
}

/** Runs one seeded sequence. Returns the first failure, or null. */
async function runSequence(seed: number, steps: number, counts: Record<string, number>): Promise<string | null> {
  const w = await makeWorld(4)
  /* Two of the four have limits: C soft at 800, D hard at 1,500. */
  await w.fx.db.execute(`UPDATE customers SET credit_enforcement = 'soft', credit_limit = 80000 WHERE id = ?`, [w.customers[2]!])
  await w.fx.db.execute(`UPDATE customers SET credit_enforcement = 'hard', credit_limit = 150000 WHERE id = ?`, [w.customers[3]!])
  const s: Sim = { w, rng: prng(seed), pending: new Map(), counts }
  try {
    for (let i = 0; i < steps; i++) {
      let label: string
      try {
        label = await step(s)
      } catch (e) {
        label = `THREW ${(e as Error).message.slice(0, 80)}`
      }
      w.log.push(label)
      const key = label.split(' ').slice(0, 1).join(' ') + (label.includes(' ok') ? ' ok' : '')
      counts[key] = (counts[key] ?? 0) + 1
      try {
        expect(label, `seed ${seed} step ${i}`).not.toContain('BREACH')
        await invariant(w, `seed ${seed} step ${i}: ${label}`)
      } catch (e) {
        return (e as Error).message.split('\n').slice(0, 3).join('\n')
      }
    }
    return null
  } finally {
    await w.fx.db.close()
  }
}

describe('credit: seeded random sequences over four customers', () => {
  it('runs', async () => {
    const counts: Record<string, number> = {}
    const failures: string[] = []
    const SEEDS = Number(process.env.SIM_SEEDS ?? 24)
    const STEPS = Number(process.env.SIM_STEPS ?? 20)
    const FROM = Number(process.env.SIM_FROM ?? 1)
    for (let seed = FROM; seed < FROM + SEEDS; seed++) {
      const f = await runSequence(seed, STEPS, counts)
      if (f) failures.push(f)
    }
    if (process.env.SIM_OUT) {
      const { writeFileSync } = await import('node:fs')
      writeFileSync(process.env.SIM_OUT, JSON.stringify(timing) + JSON.stringify(counts, null, 1) + '\n' + failures.join('\n\n'))
    }
    expect(failures).toEqual([])
  }, Number(process.env.SIM_TIMEOUT ?? 120_000))
})

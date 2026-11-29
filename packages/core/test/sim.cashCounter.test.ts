import { describe, it, expect } from 'vitest'
import { rupees, type Money } from '../src/money.js'
import { fromUnits } from '../src/quantity.js'
import { createBill, submitBill, amendBill, saveDraft, cancelBill } from '../src/services/billing.js'
import { createReturn, submitReturn, cancelReturn } from '../src/services/returns.js'
import { recordPayment, refundAdvance, advanceCredit, cancelPayment } from '../src/services/payments.js'
import { getOrOpenSession, closeSession, sessionSummary, sessionMovements, recordPayout, countDrawer } from '../src/services/cash.js'
import { createRegister } from '../src/services/registers.js'
import { postMovement } from '../src/services/stock.js'
import { findDiscrepancies } from '../src/services/discrepancies.js'
import { freshDb, makeProduct, makeCustomer, type Fixture } from './helpers.js'
import { newId } from '../src/ids.js'
import type { PaymentInput } from '../src/services/billing/types.js'

/*
 * The cash counter, stress-tested: bills, cancels, corrections, returns,
 * receipts, advance refunds and payouts across two counters, with drawers
 * opened and closed in between. After every step the drawers are held to a
 * model of what physically happened at each one, and the shop to its books.
 *
 * The model follows the code's documented intent:
 * - money goes into / out of the drawer *open now* at the counter concerned
 *   (`submit.ts`: "The drawer"; `refund.ts`: "Out of whichever drawer is open
 *   now"); with none open, nothing moves ("as a sale does");
 * - a bill's cancel and a return's refund use the bill's own counter; a
 *   correction hands the original's money back at the counter raising it
 *   (`cancelBillIn`'s `drawerRegisterId`) and takes the new tenders there too;
 * - credit and loyalty never touch a drawer.
 */

type M = 'cash' | 'upi' | 'card'
const METHODS: M[] = ['cash', 'upi', 'card']

function rng(seed: number) {
  let s = seed >>> 0
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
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
type Rng = ReturnType<typeof rng>

interface SessionModel {
  registerId: string
  opening: number
  inn: Record<M, number>
  out: Record<M, number>
}

interface Shop {
  fx: Fixture
  regs: string[]
  products: string[]
  customers: string[]
  open: Map<string, string | null>
  sessions: Map<string, SessionModel>
  closed: Map<string, { summary: unknown; row: unknown; movements: unknown }>
  payouts: Record<M, number>
  baseline: string[]
  clock: Date
  alwaysOpen: boolean
  log: string[]
}

const tick = (s: Shop, minutes = 7) => { s.clock = new Date(s.clock.getTime() + minutes * 60_000); return s.clock }

async function setup(alwaysOpen: boolean): Promise<Shop> {
  const fx = await freshDb()
  const pen = await makeProduct(fx.db, { name: 'Pen', baseRate: rupees(100), taxRateBp: 0 })
  const ink = await makeProduct(fx.db, { name: 'Ink', baseRate: 5937 as Money, taxRateBp: 1800 })
  await fx.db.transaction(async (tx) => {
    for (const [p, cost] of [[pen, rupees(50)], [ink, rupees(30)]] as const) {
      await postMovement(tx, {
        productId: p, qtyChange: fromUnits(100000), unitCost: cost,
        voucherType: 'opening', voucherId: newId(), postingDate: '2026-01-01',
      })
    }
  })
  const b = await createRegister(fx.db, { name: 'Back counter', prefix: 'BC', actorId: fx.adminId })
  if (!b.ok) throw new Error(b.code)
  const customers: string[] = []
  for (const n of ['Khata One', 'Khata Two']) customers.push(await makeCustomer(fx.db, n))
  const shop: Shop = {
    fx, regs: [fx.seed.registerId, b.registerId], products: [pen, ink], customers,
    open: new Map(), sessions: new Map(), closed: new Map(),
    payouts: { cash: 0, upi: 0, card: 0 },
    baseline: [], clock: new Date('2026-06-01T09:00:00'), alwaysOpen, log: [],
  }
  for (const r of shop.regs) { shop.open.set(r, null); await openAt(shop, r, rupees(500)) }
  shop.baseline = (await findDiscrepancies(fx.db)).map((d) => d.detail).sort()
  return shop
}

async function openAt(s: Shop, registerId: string, opening: number) {
  const { sessionId, opened } = await getOrOpenSession(s.fx.db, {
    registerId, userId: s.fx.adminId, openingCash: opening as Money, now: tick(s, 1),
  })
  if (opened) {
    s.sessions.set(sessionId, { registerId, opening, inn: { cash: 0, upi: 0, card: 0 }, out: { cash: 0, upi: 0, card: 0 } })
  }
  s.open.set(registerId, sessionId)
}

/** What physically happened at the drawer open at `registerId`, if one is. */
function move(s: Shop, registerId: string, dir: 'in' | 'out', method: string, amount: number) {
  if (method === 'credit' || method === 'loyalty' || method === 'adjustment' || amount <= 0) return
  const sid = s.open.get(registerId)
  if (!sid) return
  const m = s.sessions.get(sid)!
  if (dir === 'in') m.inn[method as M] += amount
  else m.out[method as M] += amount
}

async function tendersOf(s: Shop, billId: string) {
  return s.fx.db.query<{ method: string; amount: number }>('SELECT method, amount FROM bill_payments WHERE bill_id = ?', [billId])
}

function payFor(r: Rng, total: number, customerId: string | null): PaymentInput[] {
  const kinds = ['cash', 'tendered', 'upi', 'card', 'split', 'split3', ...(customerId ? ['credit', 'partCredit'] : [])]
  const k = r.pick(kinds)
  const T = total as Money
  if (total < 3 && (k === 'split' || k === 'split3' || k === 'partCredit')) return [{ method: 'cash', amount: T }]
  switch (k) {
    case 'cash': return [{ method: 'cash', amount: T }]
    case 'tendered': return [{ method: 'cash', amount: T, tendered: (total + r.pick([0, 1, 50, 1000, 50000])) as Money }]
    case 'upi': return [{ method: 'upi', amount: T }]
    case 'card': return [{ method: 'card', amount: T }]
    case 'split': { const a = r.int(1, total - 1); return [{ method: 'cash', amount: a as Money }, { method: 'upi', amount: (total - a) as Money }] }
    case 'split3': {
      const a = r.int(1, total - 2); const b = r.int(1, total - a - 1)
      return [{ method: 'cash', amount: a as Money }, { method: 'card', amount: b as Money }, { method: 'upi', amount: (total - a - b) as Money }]
    }
    case 'credit': return [{ method: 'credit', amount: T }]
    default: { const a = r.int(1, total - 1); return [{ method: 'cash', amount: a as Money }, { method: 'credit', amount: (total - a) as Money }] }
  }
}

function linesFor(r: Rng, s: Shop) {
  const n = r.int(1, 2)
  return Array.from({ length: n }, (_, i) => ({ productId: s.products[i]!, qty: fromUnits(r.int(1, 5)) }))
}

/* ── operations ─────────────────────────────────────────────────────────── */

async function opSell(s: Shop, r: Rng) {
  const reg = r.pick(s.regs)
  const customerId = r.chance(0.6) ? r.pick(s.customers) : null
  const now = tick(s)
  const draft = await createBill(s.fx.db, {
    registerId: reg, ...(customerId ? { customerId } : {}), lines: linesFor(r, s), actorId: s.fx.adminId, now,
  })
  if (!draft.ok) throw new Error(`createBill ${draft.code}`)
  const payments = payFor(r, draft.grandTotal, customerId)
  const done = await submitBill(s.fx.db, { billId: draft.billId, payments, actorId: s.fx.adminId, now })
  if (!done.ok) throw new Error(`submitBill ${done.code}`)
  for (const p of payments) move(s, reg, 'in', p.method, p.amount)
  const [row] = await s.fx.db.query<{ session_id: string | null }>('SELECT session_id FROM bills WHERE id = ?', [draft.billId])
  expect(row!.session_id, 'a bill records the drawer open at its counter').toBe(s.open.get(reg) ?? null)
  s.log.push(`sell ${reg === s.regs[0] ? 'A' : 'B'} ${payments.map((p) => `${p.method}:${p.amount}`).join('+')}`)
}

async function standingBills(s: Shop) {
  return s.fx.db.query<{ id: string; register_id: string; customer_id: string | null }>(
    'SELECT id, register_id, customer_id FROM bills WHERE docstatus = 1 ORDER BY created_at, id')
}

async function opCancel(s: Shop, r: Rng) {
  const bills = await standingBills(s)
  if (!bills.length) return
  const bill = r.pick(bills)
  const tenders = await tendersOf(s, bill.id)
  const res = await cancelBill(s.fx.db, { billId: bill.id, actorId: s.fx.adminId, now: tick(s) })
  if (!res.ok) { s.log.push(`cancel refused ${res.code}`); return }
  for (const t of tenders) move(s, bill.register_id, 'out', t.method, t.amount)
  s.log.push(`cancel ${tenders.map((t) => `${t.method}:${t.amount}`).join('+')}`)
}

async function opCorrect(s: Shop, r: Rng) {
  const pool = r.chance(0.15)
    ? await s.fx.db.query<{ id: string; register_id: string; customer_id: string | null; docstatus: number }>(
      `SELECT id, register_id, customer_id, docstatus FROM bills b WHERE docstatus = 2
         AND NOT EXISTS (SELECT 1 FROM bills c WHERE c.amended_from = b.id AND c.docstatus <> 2) ORDER BY id`)
    : (await standingBills(s)).map((b) => ({ ...b, docstatus: 1 }))
  if (!pool.length) return
  const bill = r.pick(pool)
  const at = r.pick(s.regs)
  const tenders = bill.docstatus === 1 ? await tendersOf(s, bill.id) : []
  const now = tick(s)
  const opened = await amendBill(s.fx.db, { billId: bill.id, registerId: at, actorId: s.fx.adminId, now })
  if (!opened.ok) { s.log.push(`amend refused ${opened.code}`); return }
  const saved = await saveDraft(s.fx.db, {
    billId: opened.billId, registerId: at, customerId: bill.customer_id, lines: linesFor(r, s), actorId: s.fx.adminId, now,
  })
  if (!saved.ok) throw new Error(`saveDraft ${saved.code}`)
  const [d] = await s.fx.db.query<{ grand_total: number }>('SELECT grand_total FROM bills WHERE id = ?', [opened.billId])
  const total = d!.grand_total

  if (r.chance(0.2)) {
    // Paid wrong first: refused, and nothing may have moved.
    const bad = await submitBill(s.fx.db, {
      billId: opened.billId, payments: [{ method: 'cash', amount: (total + 1) as Money }], actorId: s.fx.adminId, now,
    })
    expect(bad.ok).toBe(false)
    await checkAll(s, 'after a refused correction')
  }
  const payments = payFor(r, total, bill.customer_id)
  const done = await submitBill(s.fx.db, { billId: opened.billId, payments, actorId: s.fx.adminId, now: tick(s) })
  if (!done.ok) throw new Error(`correction submit ${done.code}`)
  for (const t of tenders) move(s, at, 'out', t.method, t.amount)
  for (const p of payments) move(s, at, 'in', p.method, p.amount)
  s.log.push(`correct ${bill.register_id === s.regs[0] ? 'A' : 'B'}->${at === s.regs[0] ? 'A' : 'B'} `
    + `${tenders.map((t) => `${t.method}:${t.amount}`).join('+')} => ${payments.map((p) => `${p.method}:${p.amount}`).join('+')}`)
}

async function opReturn(s: Shop, r: Rng) {
  const bills = await standingBills(s)
  if (!bills.length) return
  const bill = r.pick(bills)
  const [item] = await s.fx.db.query<{ id: string }>('SELECT id FROM bill_items WHERE bill_id = ? ORDER BY idx LIMIT 1', [bill.id])
  const refundMethod = r.pick(['cash', 'upi', 'card', 'credit'] as const)
  if (refundMethod === 'credit' && !bill.customer_id) return
  const now = tick(s)
  const ret = await createReturn(s.fx.db, {
    billId: bill.id, lines: [{ billItemId: item!.id, qty: fromUnits(1) }], refundMethod, actorId: s.fx.adminId, now,
  })
  if (!ret.ok) { s.log.push(`return refused ${ret.code}`); return }
  const sub = await submitReturn(s.fx.db, { returnId: ret.returnId, actorId: s.fx.adminId, now })
  if (!sub.ok) { s.log.push(`return submit refused ${sub.code}`); return }
  if (refundMethod !== 'credit') move(s, bill.register_id, 'out', refundMethod, sub.refundCash)
  s.log.push(`return ${refundMethod}:${sub.refundCash}`)
}

async function opCancelReturn(s: Shop, r: Rng) {
  const rets = await s.fx.db.query<{ id: string; refund_method: string; refund_cash: number; register_id: string }>(
    `SELECT r.id, r.refund_method, r.refund_cash, b.register_id FROM sales_returns r JOIN bills b ON b.id = r.bill_id
      WHERE r.docstatus = 1 ORDER BY r.id`)
  if (!rets.length) return
  const ret = r.pick(rets)
  const res = await cancelReturn(s.fx.db, { returnId: ret.id, actorId: s.fx.adminId, now: tick(s) })
  if (!res.ok) return
  if (ret.refund_method !== 'credit') move(s, ret.register_id, 'in', ret.refund_method, ret.refund_cash)
  s.log.push(`cancel return ${ret.refund_method}:${ret.refund_cash}`)
}

async function opReceipt(s: Shop, r: Rng) {
  const customerId = r.pick(s.customers)
  const reg = r.pick(s.regs)
  const method = r.pick(METHODS)
  const amount = r.int(1, 40000)
  const res = await recordPayment(s.fx.db, { customerId, amount: amount as Money, method, registerId: reg, actorId: s.fx.adminId, now: tick(s) })
  if (!res.ok) throw new Error(`recordPayment ${res.code}`)
  move(s, reg, 'in', method, amount)
  s.log.push(`receipt ${method}:${amount}`)
}

async function opRefundAdvance(s: Shop, r: Rng) {
  const customerId = r.pick(s.customers)
  const held = (await advanceCredit(s.fx.db, customerId)).amount
  if (held <= 0) return
  const reg = r.pick(s.regs)
  const method = r.pick(METHODS)
  const amount = r.int(1, held)
  const res = await refundAdvance(s.fx.db, { customerId, amount: amount as Money, method, registerId: reg, actorId: s.fx.adminId, now: tick(s) })
  if (!res.ok) throw new Error(`refundAdvance ${res.code}`)
  move(s, reg, 'out', method, amount)
  s.log.push(`advance refund ${method}:${amount}`)
}

async function opPayout(s: Shop, r: Rng) {
  const reg = r.pick(s.regs)
  const sid = s.open.get(reg)
  const amount = r.int(1, 20000)
  if (!sid) {
    // A drawer counted and closed takes no payout.
    const last = [...s.closed.keys()].pop()
    if (last) expect(await recordPayout(s.fx.db, { sessionId: last, amount: amount as Money, reason: 'tea', userId: s.fx.adminId }))
      .toEqual({ ok: false, code: 'SESSION_CLOSED' })
    return
  }
  const res = await recordPayout(s.fx.db, { sessionId: sid, amount: amount as Money, reason: 'tea', userId: s.fx.adminId, now: tick(s) })
  expect(res).toEqual({ ok: true })
  move(s, reg, 'out', 'cash', amount)
  s.payouts.cash += amount
  s.log.push(`payout ${amount}`)
}

async function opClose(s: Shop, r: Rng) {
  const reg = r.pick(s.regs)
  const sid = s.open.get(reg)
  if (!sid) { await openAt(s, reg, r.int(0, 100000)); s.log.push('open'); return }
  const sum = await sessionSummary(s.fx.db, sid)
  const actual = r.chance(0.5) ? sum.expectedCash : ((sum.expectedCash + r.int(-5000, 5000)) as Money)
  const closed = await closeSession(s.fx.db, { sessionId: sid, actualCash: actual, userId: s.fx.adminId, now: tick(s) })
  expect(closed.expectedCash).toBe(sum.expectedCash)
  s.open.set(reg, null)
  s.closed.set(sid, await snapshot(s, sid))
  s.log.push(`close ${reg === s.regs[0] ? 'A' : 'B'} variance ${actual - sum.expectedCash}`)
  if (s.alwaysOpen || r.chance(0.5)) { await openAt(s, reg, r.int(0, 100000)); s.log.push('reopen') }
}

async function opDay(s: Shop) {
  s.clock = new Date(s.clock.getTime() + 24 * 3600_000)
  s.log.push('next day')
}

async function snapshot(s: Shop, sid: string) {
  return {
    summary: await sessionSummary(s.fx.db, sid),
    row: (await s.fx.db.query('SELECT * FROM cash_sessions WHERE id = ?', [sid]))[0],
    movements: await sessionMovements(s.fx.db, sid, 10000),
  }
}

/* ── the invariants ─────────────────────────────────────────────────────── */

async function checkAll(s: Shop, where: string) {
  const ctx = `${where}\n${s.log.slice(-8).join('\n')}`
  const db = s.fx.db

  // 1. Each session against what physically happened at its drawer.
  const rows = await db.query<{ session_id: string; method: string; direction: string; total: number }>(
    `SELECT session_id, method, direction, SUM(amount) AS total FROM cash_movements GROUP BY session_id, method, direction`)
  for (const [sid, m] of s.sessions) {
    const got = (method: M, dir: string) => rows.find((x) => x.session_id === sid && x.method === method && x.direction === dir)?.total ?? 0
    for (const method of METHODS) {
      expect(got(method, 'in'), `${ctx}\n${sid} ${method} in`).toBe(m.inn[method])
      expect(got(method, 'out'), `${ctx}\n${sid} ${method} out`).toBe(m.out[method])
    }
    if (!s.closed.has(sid)) {
      const sum = await sessionSummary(db, sid)
      expect(sum.expectedCash, `${ctx}\nexpected cash`).toBe(m.opening + m.inn.cash - m.out.cash)
      expect(sum.nonCashIn, ctx).toBe(m.inn.upi + m.inn.card)
    }
  }
  expect(rows.filter((x) => !s.sessions.has(x.session_id)), 'a movement in no session the shop opened').toEqual([])

  // 2. A counted drawer is finished.
  for (const [sid, snap] of s.closed) expect(await snapshot(s, sid), `${ctx}\nclosed ${sid} changed`).toEqual(snap)

  // 3. Per method, all drawers together against the standing documents --
  //    exact only while every counter has always had a drawer open.
  if (s.alwaysOpen) {
    const [doc] = await db.query<Record<string, number>>(`SELECT
      ${METHODS.map((m) => `
        COALESCE((SELECT SUM(bp.amount) FROM bill_payments bp JOIN bills b ON b.id = bp.bill_id WHERE b.docstatus = 1 AND bp.method = '${m}'), 0)
      + COALESCE((SELECT SUM(amount) FROM payment_entries WHERE docstatus = 1 AND party_type = 'customer' AND direction = 'in' AND method = '${m}'), 0)
      - COALESCE((SELECT SUM(amount) FROM payment_entries WHERE docstatus = 1 AND party_type = 'customer' AND direction = 'out' AND method = '${m}'), 0)
      - COALESCE((SELECT SUM(refund_cash) FROM sales_returns WHERE docstatus = 1 AND refund_method = '${m}'), 0) AS ${m}`).join(',')}`)
    for (const m of METHODS) {
      const net = rows.filter((x) => x.method === m).reduce((a, x) => a + (x.direction === 'in' ? x.total : -x.total), 0)
      expect(net, `${ctx}\nall drawers, ${m}`).toBe(doc![m]! - s.payouts[m])
    }
  }

  // 4. The books balance, and the problems page has nothing new.
  const [gl] = await db.query<{ d: number; c: number }>('SELECT COALESCE(SUM(debit),0) AS d, COALESCE(SUM(credit),0) AS c FROM gl_entries')
  expect(gl!.d, `${ctx}\nbooks`).toBe(gl!.c)
  expect((await findDiscrepancies(db)).map((d) => d.detail).sort(), ctx).toEqual(s.baseline)

  // 5. Every issued bill is paid in full by its tenders.
  const unpaid = await db.query(
    `SELECT b.doc_no, b.grand_total, COALESCE((SELECT SUM(amount) FROM bill_payments WHERE bill_id = b.id), 0) AS paid
       FROM bills b WHERE b.docstatus IN (1, 2) AND b.grand_total <> COALESCE((SELECT SUM(amount) FROM bill_payments WHERE bill_id = b.id), 0)`)
  expect(unpaid, ctx).toEqual([])
}

/* ── the run ────────────────────────────────────────────────────────────── */

type Op = 'sell' | 'cancel' | 'correct' | 'return' | 'cancelReturn' | 'receipt' | 'refundAdvance' | 'payout' | 'close' | 'day'
const WEIGHTS: [Op, number][] = [
  ['sell', 30], ['correct', 18], ['cancel', 6], ['return', 8], ['cancelReturn', 3],
  ['receipt', 8], ['refundAdvance', 4], ['payout', 4], ['close', 8], ['day', 3],
]
const RUN: Record<Op, (s: Shop, r: Rng) => Promise<void>> = {
  sell: opSell, cancel: opCancel, correct: opCorrect, return: opReturn, cancelReturn: opCancelReturn,
  receipt: opReceipt, refundAdvance: opRefundAdvance, payout: opPayout, close: opClose, day: (s) => opDay(s),
}

function plan(seed: number, n: number): Op[] {
  const r = rng(seed)
  const total = WEIGHTS.reduce((a, [, w]) => a + w, 0)
  return Array.from({ length: n }, () => {
    let x = r.next() * total
    for (const [op, w] of WEIGHTS) { if ((x -= w) < 0) return op }
    return 'sell'
  })
}

async function runPlan(ops: Op[], seed: number, alwaysOpen: boolean) {
  const s = await setup(alwaysOpen)
  const r = rng(seed * 7919 + 1)
  try {
    await checkAll(s, 'after setup')
    for (let i = 0; i < ops.length; i++) {
      await RUN[ops[i]!](s, r)
      await checkAll(s, `seed ${seed} step ${i} ${ops[i]}`)
    }
  } finally {
    if (process.env.SIM_STATS) { const c: Record<string, number> = {}; for (const l of s.log) { const k = l.split(' ').slice(0, 2).join(' ').replace(/[:\d+-].*$/, ''); c[k] = (c[k] ?? 0) + 1 } (await import('node:fs')).appendFileSync(process.env.SIM_STATS, JSON.stringify(c) + '\n') }
    await s.fx.db.close()
  }
}

describe('the cash counter, simulated', () => {
  const SEEDS = 10
  const STEPS = 30
  for (const alwaysOpen of [true, false]) {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const ops = plan(seed, STEPS)
      it(`${alwaysOpen ? 'drawers always open' : 'drawers come and go'}, seed ${seed}, forwards`, () => runPlan(ops, seed, alwaysOpen), 30_000)
      it(`${alwaysOpen ? 'drawers always open' : 'drawers come and go'}, seed ${seed}, backwards`, () => runPlan([...ops].reverse(), seed + 1000, alwaysOpen), 30_000)
    }
  }
})

/* ── targeted ───────────────────────────────────────────────────────────── */

async function oneSale(s: Shop, reg: string, payments: (total: Money) => PaymentInput[], customerId: string | null = null) {
  const now = tick(s)
  const draft = await createBill(s.fx.db, {
    registerId: reg, ...(customerId ? { customerId } : {}),
    lines: [{ productId: s.products[0]!, qty: fromUnits(1) }], actorId: s.fx.adminId, now,
  })
  if (!draft.ok) throw new Error(draft.code)
  const done = await submitBill(s.fx.db, { billId: draft.billId, payments: payments(draft.grandTotal), actorId: s.fx.adminId, now })
  if (!done.ok) throw new Error(done.code)
  return draft.billId
}

async function correctAt(s: Shop, billId: string, at: string, payments: PaymentInput[]) {
  const now = tick(s)
  const opened = await amendBill(s.fx.db, { billId, registerId: at, actorId: s.fx.adminId, now })
  if (!opened.ok) throw new Error(opened.code)
  const done = await submitBill(s.fx.db, { billId: opened.billId, payments, actorId: s.fx.adminId, now })
  if (!done.ok) throw new Error(done.code)
  return opened.billId
}

const summaryAt = async (s: Shop, reg: string) => sessionSummary(s.fx.db, s.open.get(reg)!)

describe('the cash counter, case by case', () => {
  it('cash to upi on the same drawer: the cash goes back out, the upi comes in', async () => {
    const s = await setup(true)
    const [A] = s.regs as [string, string]
    const bill = await oneSale(s, A, (t) => [{ method: 'cash', amount: t }])
    await correctAt(s, bill, A, [{ method: 'upi', amount: rupees(100) }])
    const sum = await summaryAt(s, A)
    expect(sum).toMatchObject({ expectedCash: rupees(500), cashIn: rupees(100), cashOut: rupees(100), nonCashIn: rupees(100) })
    await s.fx.db.close()
  })

  it('upi to cash: a upi out and cash in', async () => {
    const s = await setup(true)
    const [A] = s.regs as [string, string]
    const bill = await oneSale(s, A, (t) => [{ method: 'upi', amount: t }])
    await correctAt(s, bill, A, [{ method: 'cash', amount: rupees(100) }])
    const mv = await sessionMovements(s.fx.db, s.open.get(A)!)
    expect(mv.map((m) => `${m.direction}:${m.method}:${m.amount}:${m.sourceType}`).sort())
      .toEqual(['in:cash:10000:bill', 'in:upi:10000:bill', 'out:upi:10000:bill_cancel'])
    expect((await summaryAt(s, A)).expectedCash).toBe(rupees(600))
    await s.fx.db.close()
  })

  it('a bill sold at A and corrected at B: A untouched, B hands back and takes in', async () => {
    const s = await setup(true)
    const [A, B] = s.regs as [string, string]
    const bill = await oneSale(s, A, (t) => [{ method: 'cash', amount: t }])
    const before = await summaryAt(s, A)
    await correctAt(s, bill, B, [{ method: 'cash', amount: rupees(100) }])
    expect(await summaryAt(s, A)).toEqual(before)
    expect(await summaryAt(s, B)).toMatchObject({ expectedCash: rupees(500), cashIn: rupees(100), cashOut: rupees(100) })
    await s.fx.db.close()
  })

  it('a cash bill whose drawer was counted, corrected to upi today: today\'s drawer is a cash payout short of the cash in it', async () => {
    /* Documented (submit.ts "The drawer", refund.ts "Out of whichever drawer is
       open now"): a closed drawer is never reached back into. The upshot for a
       correction that only changes the *method* is that today's drawer expects
       100 less cash than it holds unless the cashier really hands 100 cash back
       and takes 100 by UPI. See the report: a judgement call. */
    const s = await setup(true)
    const [A] = s.regs as [string, string]
    const bill = await oneSale(s, A, (t) => [{ method: 'cash', amount: t }])
    const first = s.open.get(A)!
    const firstSum = await sessionSummary(s.fx.db, first)
    await closeSession(s.fx.db, { sessionId: first, actualCash: firstSum.expectedCash, userId: s.fx.adminId, now: tick(s) })
    s.open.set(A, null)
    await openAt(s, A, rupees(500))
    await correctAt(s, bill, A, [{ method: 'upi', amount: rupees(100) }])
    expect(await sessionSummary(s.fx.db, first)).toEqual(firstSum)
    expect(await summaryAt(s, A)).toMatchObject({ expectedCash: rupees(400), cashOut: rupees(100), nonCashIn: rupees(100) })
    await s.fx.db.close()
  })

  it('a correction raised with no drawer open moves no drawer, the original\'s or its own', async () => {
    const s = await setup(true)
    const [A, B] = s.regs as [string, string]
    const bill = await oneSale(s, A, (t) => [{ method: 'cash', amount: t }])
    const sid = s.open.get(B)!
    await closeSession(s.fx.db, { sessionId: sid, actualCash: rupees(500), userId: s.fx.adminId, now: tick(s) })
    s.open.set(B, null)
    const aBefore = await summaryAt(s, A)
    const corr = await correctAt(s, bill, B, [{ method: 'cash', amount: rupees(100) }])
    expect(await summaryAt(s, A)).toEqual(aBefore)
    const [row] = await s.fx.db.query<{ session_id: string | null }>('SELECT session_id FROM bills WHERE id = ?', [corr])
    expect(row!.session_id).toBeNull()
    expect((await s.fx.db.query('SELECT 1 FROM cash_movements WHERE source_id IN (?, ?)', [bill, corr])).length).toBe(1) // only the sale's own in
    await s.fx.db.close()
  })

  it('countDrawer: notes and coins in paise, junk ignored', async () => {
    expect(await countDrawer({ '500': 2, '10': 3, '0.5': 2, x: 4, '20': -1, '5': 1.5 })).toBe(rupees(1031))
  })

  /* BUG: cancelling a customer receipt taken in cash leaves its cash in the
     drawer's count. The books reverse it (`reverseVoucherGl`), the khata goes
     back up, and the drawer still expects the money -- the same gap
     `returns/cancel.ts` documents having fixed for a cancelled refund ("the
     books had the money back and the drawer was never told"). The Credit
     screen offers this ("Cancel MR-..."). */
  it('cancelling a cash receipt takes its cash off the drawer\'s count', async () => {
    const s = await setup(true)
    const [A] = s.regs as [string, string]
    const khata = s.customers[0]!
    await oneSale(s, A, (t) => [{ method: 'credit', amount: t }], khata)
    const paid = await recordPayment(s.fx.db, { customerId: khata, amount: rupees(100), method: 'cash', registerId: A, actorId: s.fx.adminId, now: tick(s) })
    if (!paid.ok) throw new Error(paid.code)
    expect((await summaryAt(s, A)).expectedCash).toBe(rupees(600))
    const res = await cancelPayment(s.fx.db, { paymentId: paid.paymentId, actorId: s.fx.adminId, now: tick(s) })
    expect(res.ok).toBe(true)
    try {
      expect((await summaryAt(s, A)).expectedCash).toBe(rupees(500))
    } finally { await s.fx.db.close() }
  })

  /* BUG, the same the other way: an advance handed back in cash and then
     cancelled puts the advance back on the account, and the drawer is never
     told the cash came back in. */
  it('cancelling an advance refund in cash puts its cash back in the drawer\'s count', async () => {
    const s = await setup(true)
    const [A] = s.regs as [string, string]
    const khata = s.customers[0]!
    await recordPayment(s.fx.db, { customerId: khata, amount: rupees(300), method: 'cash', registerId: A, actorId: s.fx.adminId, now: tick(s) })
    const back = await refundAdvance(s.fx.db, { customerId: khata, amount: rupees(100), method: 'cash', registerId: A, actorId: s.fx.adminId, now: tick(s) })
    if (!back.ok) throw new Error(back.code)
    expect((await summaryAt(s, A)).expectedCash).toBe(rupees(700))
    await cancelPayment(s.fx.db, { paymentId: back.paymentId, actorId: s.fx.adminId, now: tick(s) })
    expect((await advanceCredit(s.fx.db, khata)).amount).toBe(rupees(300))
    try {
      expect((await summaryAt(s, A)).expectedCash).toBe(rupees(800))
    } finally { await s.fx.db.close() }
  })
})

describe('the cash counter, judgement calls pinned as they behave', () => {
  /* A return or a plain cancel has no counter of its own: the money goes out
     of the drawer of the counter the *bill* was sold at (`submitReturn` passes
     `bill.registerId` to `payRefund`; `cancelBill` calls `cancelBillIn`
     without `drawerRegisterId`). A correction, since this change, uses the
     counter raising it. So the same cash handed back at counter B lands in
     A's count for a return or cancel, and in B's for a correction; and with
     A's drawer closed it is in no count at all, though B's is open and the
     cash physically left it. Pinned here as it behaves today. */
  it('a return of A\'s cash bill, handled while A is closed and B open, moves no drawer', async () => {
    const s = await setup(true)
    const [A, B] = s.regs as [string, string]
    const bill = await oneSale(s, A, (t) => [{ method: 'cash', amount: t }])
    await closeSession(s.fx.db, { sessionId: s.open.get(A)!, actualCash: rupees(600), userId: s.fx.adminId, now: tick(s) })
    s.open.set(A, null)
    const bBefore = await summaryAt(s, B)
    const [item] = await s.fx.db.query<{ id: string }>('SELECT id FROM bill_items WHERE bill_id = ?', [bill])
    const ret = await createReturn(s.fx.db, { billId: bill, lines: [{ billItemId: item!.id, qty: fromUnits(1) }], refundMethod: 'cash', actorId: s.fx.adminId, now: tick(s) })
    if (!ret.ok) throw new Error(ret.code)
    const sub = await submitReturn(s.fx.db, { returnId: ret.returnId, actorId: s.fx.adminId, now: tick(s) })
    expect(sub).toMatchObject({ ok: true, refundCash: rupees(100) })
    expect(await summaryAt(s, B)).toEqual(bBefore)
    expect((await s.fx.db.query(`SELECT 1 FROM cash_movements WHERE source_type = 'sales_return'`)).length).toBe(0)
    await s.fx.db.close()
  })

  it('the same bill cancelled instead: no drawer either; corrected at B: B\'s drawer', async () => {
    const s = await setup(true)
    const [A, B] = s.regs as [string, string]
    const one = await oneSale(s, A, (t) => [{ method: 'cash', amount: t }])
    const two = await oneSale(s, A, (t) => [{ method: 'cash', amount: t }])
    await closeSession(s.fx.db, { sessionId: s.open.get(A)!, actualCash: rupees(700), userId: s.fx.adminId, now: tick(s) })
    s.open.set(A, null)
    expect((await cancelBill(s.fx.db, { billId: one, actorId: s.fx.adminId, now: tick(s) })).ok).toBe(true)
    expect((await summaryAt(s, B)).cashOut).toBe(0)
    await correctAt(s, two, B, [{ method: 'upi', amount: rupees(100) }])
    expect(await summaryAt(s, B)).toMatchObject({ cashOut: rupees(100), nonCashIn: rupees(100) })
    await s.fx.db.close()
  })

  it('a negative float is refused by the database; a payout may still take a drawer below zero', async () => {
    const s = await setup(true)
    const [A] = s.regs as [string, string]
    await closeSession(s.fx.db, { sessionId: s.open.get(A)!, actualCash: rupees(500), userId: s.fx.adminId, now: tick(s) })
    await expect(getOrOpenSession(s.fx.db, { registerId: A, userId: s.fx.adminId, openingCash: rupees(-50), now: tick(s) }))
      .rejects.toThrow()
    const { sessionId } = await getOrOpenSession(s.fx.db, { registerId: A, userId: s.fx.adminId, openingCash: rupees(50), now: tick(s) })
    expect(await recordPayout(s.fx.db, { sessionId, amount: rupees(1000), reason: null, userId: s.fx.adminId })).toEqual({ ok: true })
    expect((await sessionSummary(s.fx.db, sessionId)).expectedCash).toBe(rupees(-950))
    await s.fx.db.close()
  })

  it('a correction paid twice with one idempotency key moves the drawer once', async () => {
    const s = await setup(true)
    const [A] = s.regs as [string, string]
    const bill = await oneSale(s, A, (t) => [{ method: 'cash', amount: t }])
    const opened = await amendBill(s.fx.db, { billId: bill, registerId: A, actorId: s.fx.adminId, now: tick(s) })
    if (!opened.ok) throw new Error(opened.code)
    for (let i = 0; i < 2; i++) {
      const done = await submitBill(s.fx.db, { billId: opened.billId, payments: [{ method: 'upi', amount: rupees(100) }], idempotencyKey: 'k1', actorId: s.fx.adminId, now: tick(s) })
      expect(done.ok).toBe(true)
    }
    expect(await summaryAt(s, A)).toMatchObject({ cashIn: rupees(100), cashOut: rupees(100), nonCashIn: rupees(100), movementCount: 3 })
    await s.fx.db.close()
  })
})

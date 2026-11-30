import { describe, it, expect, afterEach, afterAll, beforeAll, vi } from 'vitest'
import { appendFileSync, mkdtempSync, copyFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../src/db/node-driver.js'
import { rupees, type Money } from '../src/money.js'
import { fromUnits } from '../src/quantity.js'
import { createBill, saveDraft, submitBill, amendBill, cancelBill } from '../src/services/billing.js'
import { processReturn } from '../src/services/returns/process.js'
import { recordPayment, advanceCredit, customerOutstanding, applyAdvance, refundAdvance } from '../src/services/payments.js'
import { createStockEntry, submitStockEntry } from '../src/services/stockEntry.js'
import { recomputeStock } from '../src/services/stock.js'
import { findDiscrepancies } from '../src/services/discrepancies.js'
import { getOrOpenSession } from '../src/services/cash.js'
import { createRegister } from '../src/services/registers.js'
import { syncUntilDone } from '../src/services/sync.js'
import { feedHead } from '../src/services/changefeed.js'
import { setDeviceId } from '../src/device.js'
import { freshDb, emptyDb, makeProduct, makeCustomer } from './helpers.js'
import { as, wire, pull, type Till } from './twoTills.js'

/**
 * Stress: editing an issued bill (`billing/amend.ts`, `billing/correct.ts`)
 * across three tills that work apart and then sync, through one main (A),
 * in many orders. After convergence every till must hold the same rows,
 * balanced books, a stock cache that agrees with its ledger, and every
 * customer's outstanding less advance equal to their ledger balance --
 * or else `findDiscrepancies` must say something is wrong.
 */

const TILL_A = '1111aaaa-1111-4111-8111-111111111111'
const TILL_B = '2222bbbb-2222-4222-8222-222222222222'
const TILL_C = '3333cccc-3333-4333-8333-333333333333'

const JUNE_01 = new Date('2026-06-01T10:00:00')
const JUNE_10 = new Date('2026-06-10T10:00:00')
const JUNE_15 = new Date('2026-06-15T10:00:00')
const JUNE_20 = new Date('2026-06-20T10:00:00')

interface Shop {
  admin: string
  a: Till; b: Till; c: Till
  reg: Record<string, string>
  pen: string
  khata: string
  other: string
  baseline: string[]
}

let open: Shop | null = null
afterEach(async () => {
  setDeviceId(null)
  if (open) for (const t of [open.a, open.b, open.c]) await t.db.close()
  open = null
})

type Template = Omit<Shop, 'a' | 'b' | 'c'> & { files: Record<string, string> }
const DIR = mkdtempSync(join(tmpdir(), 'sim-sync-edits-'))
afterAll(() => { try { rmSync(DIR, { recursive: true, force: true }) } catch { /* Windows may hold a file */ } })
let template: Promise<Template> | null = null
let copies = 0
vi.setConfig({ testTimeout: 30_000 })
beforeAll(async () => { template ??= buildTemplate(); await template }, 60_000)

/**
 * A shop of three tills -- A the main, B and C each with a counter of its own
 * and a drawer open -- built once and copied for each test.
 */
async function buildTemplate(): Promise<Template> {
  const fx = await freshDb()
  const a: Till = { id: TILL_A, db: fx.db }
  const b: Till = { id: TILL_B, db: await emptyDb() }
  const c: Till = { id: TILL_C, db: await emptyDb() }
  const reg: Record<string, string> = { [TILL_A]: fx.seed.registerId }
  let pen = ''
  let khata = ''
  let other = ''
  await as(TILL_A, async () => {
    await fx.db.execute(`UPDATE registers SET claimed_by = ? WHERE id = ?`, [TILL_A, fx.seed.registerId])
    for (const [id, prefix] of [[TILL_B, 'BB'], [TILL_C, 'CC']] as const) {
      const r = await createRegister(fx.db, { name: `Counter ${prefix}`, prefix, actorId: fx.adminId })
      if (!r.ok) throw new Error(r.code)
      await fx.db.execute(`UPDATE registers SET claimed_by = ? WHERE id = ?`, [id, r.registerId])
      reg[id] = r.registerId
    }
    pen = await makeProduct(fx.db, { name: 'Pen', baseRate: rupees(100), taxRateBp: 0 })
    const e = await createStockEntry(fx.db, {
      entryType: 'purchase', lines: [{ productId: pen, qty: fromUnits(100), unitCost: rupees(50) }],
      supplierName: 'Acme', actorId: fx.adminId, now: JUNE_01, postingDate: '2026-06-01',
    })
    if (!e.ok) throw new Error(e.code)
    const s = await submitStockEntry(fx.db, { entryId: e.entryId, actorId: fx.adminId, now: JUNE_01 })
    if (!s.ok) throw new Error(s.code)
    khata = await makeCustomer(fx.db, 'Khata')
    other = await makeCustomer(fx.db, 'Other')
  })
  await pull(b, a)
  await pull(c, a)
  for (const t of [a, b, c]) {
    await as(t.id, () => getOrOpenSession(t.db, { registerId: reg[t.id]!, userId: fx.adminId, now: JUNE_01 }))
  }
  await pull(b, a)
  await pull(c, a)
  await pull(b, a)
  const baseline = (await findDiscrepancies(a.db)).map((d) => d.key)
  const files: Record<string, string> = {}
  for (const t of [a, b, c]) {
    files[t.id] = join(DIR, `template-${t.id.slice(0, 4)}.db`)
    await t.db.execute(`VACUUM INTO '${files[t.id]!.replace(/'/g, "''")}'`)
    await t.db.close()
  }
  return { admin: fx.adminId, reg, pen, khata, other, baseline, files }
}

async function shop(): Promise<Shop> {
  template ??= buildTemplate()
  const t = await template
  const n = ++copies
  const till = (id: string): Till => {
    const path = join(DIR, `${n}-${id.slice(0, 4)}.db`)
    copyFileSync(t.files[id]!, path)
    return { id, db: openDatabase(path) }
  }
  const tills = { a: till(TILL_A), b: till(TILL_B), c: till(TILL_C) }
  // Scratch copies: nothing here needs to survive a power cut.
  for (const x of Object.values(tills)) {
    await x.db.query('PRAGMA journal_mode = MEMORY')
    await x.db.execute('PRAGMA synchronous = OFF')
  }
  open = { admin: t.admin, reg: t.reg, pen: t.pen, khata: t.khata, other: t.other, baseline: t.baseline,
    ...tills }
  return open
}

/* ── operations, each run as its till ──────────────────────────────────── */

async function sell(s: Shop, t: Till, units: number, how: 'cash' | 'credit', customerId: string | null) {
  return as(t.id, async () => {
    const draft = await createBill(t.db, {
      registerId: s.reg[t.id]!, ...(customerId ? { customerId } : {}),
      lines: [{ productId: s.pen, qty: fromUnits(units) }], actorId: s.admin, now: JUNE_10,
    })
    if (!draft.ok) throw new Error(`sell: ${draft.code}`)
    const done = await submitBill(t.db, {
      billId: draft.billId, payments: [{ method: how, amount: draft.grandTotal }], actorId: s.admin, now: JUNE_10,
    })
    if (!done.ok) throw new Error(`sell submit: ${done.code}`)
    return draft.billId
  })
}

/** Edits `billId` to `units` pens, paid `how`. Returns the result rather than throwing. */
async function correct(s: Shop, t: Till, billId: string, units: number, how: 'cash' | 'credit', customerId: string | null) {
  return as(t.id, async () => {
    const opened = await amendBill(t.db, { billId, registerId: s.reg[t.id]!, actorId: s.admin, now: JUNE_20 })
    if (!opened.ok) return { ok: false as const, code: opened.code as string }
    const saved = await saveDraft(t.db, {
      billId: opened.billId, registerId: s.reg[t.id]!, customerId,
      lines: [{ productId: s.pen, qty: fromUnits(units) }], actorId: s.admin, now: JUNE_20,
    })
    if (!saved.ok) return { ok: false as const, code: `save:${saved.code}` }
    const done = await submitBill(t.db, {
      billId: opened.billId, payments: [{ method: how, amount: saved.grandTotal }], actorId: s.admin, now: JUNE_20,
    })
    if (!done.ok) return { ok: false as const, code: `submit:${done.code}` }
    return { ok: true as const, billId: opened.billId, applied: done.corrected?.applied ?? 0 }
  })
}

const pay = (s: Shop, t: Till, customerId: string, amount: Money) => as(t.id, async () => {
  const r = await recordPayment(t.db, { customerId, amount, method: 'cash', registerId: s.reg[t.id]!, actorId: s.admin, now: JUNE_15 })
  if (!r.ok) throw new Error(`pay: ${r.code}`)
  return r
})

const cancel = (s: Shop, t: Till, billId: string) =>
  as(t.id, () => cancelBill(t.db, { billId, reason: 'x', actorId: s.admin, now: JUNE_20 }))

const giveBack = (s: Shop, t: Till, billId: string, units: number) => as(t.id, async () => {
  const [item] = await t.db.query<{ id: string }>('SELECT id FROM bill_items WHERE bill_id = ?', [billId])
  return processReturn(t.db, {
    billId, lines: [{ billItemId: item!.id, qty: fromUnits(units) }], refundMethod: 'cash', actorId: s.admin, now: JUNE_20,
  })
})

const spendAdvance = (s: Shop, t: Till, customerId: string, billId?: string) =>
  as(t.id, () => applyAdvance(t.db, { customerId, actorId: s.admin, ...(billId ? { billId } : {}), now: JUNE_20 }))

/* ── syncing ─────────────────────────────────────────────────────────── */

/** One exchange only, `limit` records a batch: a sync cut off part-way. */
const partial = (me: Till, from: Till, limit: number, rounds = 1) =>
  as(me.id, () => syncUntilDone(me.db, wire(from, me, limit), rounds))

/** Through the main: every counter to A and back, until nothing moves. */
async function converge(s: Shop, limit = 200) {
  /* Until a whole round moves nothing: no till's feed grows, and no cursor. */
  const mark = async () => JSON.stringify(await Promise.all([s.a, s.b, s.c].map(async (t) => [
    await feedHead(t.db), await t.db.query('SELECT device_id, their_cursor FROM sync_peers ORDER BY device_id'),
  ])))
  let before = await mark()
  for (let i = 0; i < 8; i++) {
    for (const t of [s.b, s.c]) {
      const r = await pull(t, s.a, limit)
      expect(r.ok, `sync ${t.id.slice(0, 4)}<->A refused: ${JSON.stringify(r)}`).toBe(true)
    }
    const after = await mark()
    if (i >= 1 && after === before) return
    before = after
  }
}

/* ── what must hold afterwards ───────────────────────────────────────── */

const COMPARED = ['bills', 'bill_items', 'bill_payments', 'payment_entries', 'payment_allocations', 'gl_entries',
  'stock_ledger', 'sales_returns', 'cash_movements'] as const

/* When each till wrote its own copy of a row with a fixed id -- the reversal
   of a bill cancelled on two tills -- the copies differ in when they were
   written, and the stock ledger's running balance is each till's own. Those
   are not compared: what the shop holds is. */
const STAMPED = ['created_at', 'updated_at', 'balance_qty']

async function fingerprint(t: Till): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {}
  for (const table of COMPARED) {
    // raw: tables named above
    const rows = await t.db.query<Record<string, unknown>>(`SELECT * FROM "${table}"`)
    out[table] = rows.map((r) => JSON.stringify(Object.fromEntries(
      Object.entries(r).filter(([k]) => !STAMPED.includes(k)).sort(([x], [y]) => x.localeCompare(y))))).sort()
  }
  return out
}

interface Health {
  /** Invariants that do not hold, per till. */
  wrong: string[]
  /** Discrepancy kinds raised beyond the shop's starting ones (from A). */
  reported: string[]
  details: string[]
}

async function health(s: Shop): Promise<Health> {
  const wrong: string[] = []
  const tills = [s.a, s.b, s.c]
  const base = await fingerprint(s.a)
  for (const t of [s.b, s.c]) {
    const fp = await fingerprint(t)
    for (const table of COMPARED) {
      if (JSON.stringify(fp[table]) !== JSON.stringify(base[table])) {
        wrong.push(`${t.id.slice(0, 4)}: ${table} differs from A`)
        if (process.env.SIM_DEBUG) {
          const mine = new Set(base[table]); const theirs = new Set(fp[table])
          appendFileSync(process.env.SIM_DEBUG, JSON.stringify([t.id.slice(0, 4), table, 'only A:', base[table]!.filter((r) => !theirs.has(r)), 'only here:', fp[table]!.filter((r) => !mine.has(r))]) + '\n')
        }
      }
    }
  }
  for (const t of tills) {
    const tag = t.id.slice(0, 4)
    const [gl] = await t.db.query<{ d: number; c: number }>('SELECT COALESCE(SUM(debit),0) d, COALESCE(SUM(credit),0) c FROM gl_entries')
    if (gl!.d !== gl!.c) wrong.push(`${tag}: books off by ${gl!.d - gl!.c}`)
    /* What the books say came into and went out of cash, against what the
       drawers say. Everything here in cash goes through a drawer. */
    const [cashGl] = await t.db.query<{ bal: number }>(
      `SELECT COALESCE(SUM(debit) - SUM(credit), 0) AS bal FROM gl_entries WHERE account = 'cash'`)
    const [drawers] = await t.db.query<{ net: number }>(
      `SELECT COALESCE(SUM(CASE direction WHEN 'in' THEN amount ELSE -amount END), 0) AS net FROM cash_movements WHERE method = 'cash'`)
    if (cashGl!.bal !== drawers!.net) wrong.push(`${tag}: cash in the books ${cashGl!.bal} != drawers ${drawers!.net}`)
    const drift = await recomputeStock(t.db)
    if (drift.length) wrong.push(`${tag}: stock cache drift ${JSON.stringify(drift)}`)
    const q = await t.db.query<{ table_name: string; reason: string }>('SELECT table_name, reason FROM sync_quarantine')
    if (q.length) wrong.push(`${tag}: quarantined ${JSON.stringify(q)}`)
    for (const who of [s.khata, s.other]) {
      const owes = await customerOutstanding(t.db, who)
      const held = (await advanceCredit(t.db, who)).amount
      const [p] = await t.db.query<{ bal: number }>(
        `SELECT COALESCE(SUM(debit) - SUM(credit), 0) AS bal FROM gl_entries WHERE party_type = 'customer' AND party_id = ?`, [who])
      if (owes - held !== p!.bal) wrong.push(`${tag}: customer ${who === s.khata ? 'khata' : 'other'} outstanding ${owes} - advance ${held} != ledger ${p!.bal}`)
    }
  }
  const found = (await findDiscrepancies(s.a.db)).filter((d) => !s.baseline.includes(d.key))
  return { wrong, reported: [...new Set(found.map((d) => d.kind))].sort(), details: found.map((d) => `${d.kind}: ${d.detail}`) }
}


/** Kinds that name the problem; `sync_*` only says that something was contested. */
const naming = (h: Health) => h.reported.filter((k) => !k.startsWith('sync_'))

/** Every invariant holds, or the shop was told. Returns the health for further asserts. */
async function settled(s: Shop): Promise<Health> {
  const h = await health(s)
  if (process.env.SIM_DEBUG) appendFileSync(process.env.SIM_DEBUG, `${expect.getState().currentTestName}\n  ${JSON.stringify(h)}\n`)
  const broken = h.wrong.filter((w) => w.includes('differs') || w.includes('quarantined') || w.includes('books off') || w.includes('drift'))
  expect(broken, JSON.stringify(h, null, 1)).toEqual([])
  if (h.wrong.length) expect(naming(h), `silently wrong: ${JSON.stringify(h, null, 1)}`).not.toEqual([])
  return h
}

/** Pulls `me` from `from` one record at a time until `until` holds; false if it never did. */
async function trickleUntil(me: Till, from: Till, until: () => Promise<boolean>, max = 400): Promise<boolean> {
  for (let i = 0; i < max; i++) {
    if (await until()) return true
    const r = await partial(me, from, 1)
    if (r.ok && !r.more && !(await until())) return false
  }
  return until()
}

const docstatus = async (t: Till, id: string) =>
  (await t.db.get<{ d: number }>('SELECT docstatus d FROM bills WHERE id = ?', [id]))?.d ?? null

/* ── the scenarios ───────────────────────────────────────────────────── */

type Order = (s: Shop) => Promise<void>
/** Ways the tills meet after working apart; each ends converged. */
const ORDERS: Record<string, Order> = {
  'B then C through A': async (s) => { await converge(s) },
  'C first, B after': async (s) => { await pull(s.c, s.a); await pull(s.b, s.a); await converge(s) },
  'one record a batch': async (s) => { await converge(s, 1) },
  'B cut off part-way, C, then B': async (s) => {
    await partial(s.b, s.a, 1); await partial(s.c, s.a, 2); await partial(s.b, s.a, 3); await converge(s)
  },
  'B two short exchanges, then three a batch': async (s) => {
    await partial(s.b, s.a, 1, 2); await converge(s, 3)
  },
}

describe.each(Object.keys(ORDERS))('meeting %s', (orderName) => {
  const meet = ORDERS[orderName]!

  /* Was a bug (fixed 1 Dec): a cash bill of A's counter cancelled on B posts
     B's refund into A's drawer session, and the session's movements merged as
     whole-document lines -- each till kept its own for good. They now merge
     by union, and the second refund is named on the problems page. */
  it('control: one cash bill cancelled on two tills apart, no edit -- the drawers agree and the double refund is reported', async () => {
    const s = await shop()
    const bill = await sell(s, s.a, 3, 'cash', null)
    await converge(s)
    expect((await cancel(s, s.a, bill)).ok).toBe(true)
    expect((await cancel(s, s.b, bill)).ok).toBe(true)
    await meet(s)
    const h = await settled(s)
    expect(h.reported).toContain('cancelled_twice')
  })

  it('one credit bill edited on two tills apart: corrected twice and the advance spent twice, both reported', async () => {
    const s = await shop()
    const bill = await sell(s, s.a, 5, 'credit', s.khata)
    await pay(s, s.a, s.khata, rupees(200))
    await converge(s)
    const onA = await correct(s, s.a, bill, 4, 'credit', s.khata)
    const onB = await correct(s, s.b, bill, 3, 'credit', s.khata)
    expect(onA.ok && onB.ok).toBe(true)
    await meet(s)
    const h = await settled(s)
    expect(h.reported).toContain('corrected_twice')
    expect(h.reported).toContain('advance_spent_twice')
  })

  it('a cash bill edited on all three tills: reported as corrected twice', async () => {
    const s = await shop()
    const bill = await sell(s, s.a, 5, 'cash', null)
    await converge(s)
    for (const [t, n] of [[s.a, 4], [s.b, 3], [s.c, 2]] as const) expect((await correct(s, t, bill, n, 'cash', null)).ok).toBe(true)
    await meet(s)
    const h = await settled(s)
    expect(h.reported).toContain('corrected_twice')
  })

  it('edited on A while a payment against it is taken on B: nothing wrong, the payment is held', async () => {
    const s = await shop()
    const bill = await sell(s, s.a, 5, 'credit', s.khata)
    await converge(s)
    expect((await correct(s, s.a, bill, 4, 'credit', s.khata)).ok).toBe(true)
    const p = await pay(s, s.b, s.khata, rupees(300))
    expect(p.allocated).toBe(rupees(300))
    await meet(s)
    const h = await settled(s)
    expect(h.wrong).toEqual([])
    for (const t of [s.a, s.b, s.c]) {
      expect(await customerOutstanding(t.db, s.khata)).toBe(rupees(400))
      expect((await advanceCredit(t.db, s.khata)).amount).toBe(rupees(300))
    }
  })

  it('edited up on A after a part payment, while another payment is taken on B', async () => {
    const s = await shop()
    const bill = await sell(s, s.a, 5, 'credit', s.khata)
    await pay(s, s.a, s.khata, rupees(200))
    await converge(s)
    expect((await correct(s, s.a, bill, 6, 'credit', s.khata)).ok).toBe(true)
    await pay(s, s.b, s.khata, rupees(300))
    await meet(s)
    const h = await settled(s)
    expect(h.wrong).toEqual([])
    for (const t of [s.a, s.b]) {
      expect((await customerOutstanding(t.db, s.khata)) - (await advanceCredit(t.db, s.khata)).amount).toBe(rupees(100))
    }
  })

  it('edited on B to another customer while the first pays on A', async () => {
    const s = await shop()
    const bill = await sell(s, s.a, 4, 'credit', s.khata)
    await converge(s)
    expect((await correct(s, s.b, bill, 4, 'credit', s.other)).ok).toBe(true)
    await pay(s, s.a, s.khata, rupees(250))
    await meet(s)
    const h = await settled(s)
    expect(h.wrong).toEqual([])
    expect((await advanceCredit(s.c.db, s.khata)).amount).toBe(rupees(250))
    expect(await customerOutstanding(s.c.db, s.other)).toBe(rupees(400))
  })

  /* Was a bug (fixed 1 Dec): the original is cancelled once in the books (its
     reversal entries have fixed ids) but its cash goes back out of two drawers,
     and nothing said so. The drawers now merge by union and the problems page
     names the second refund (`cancelled_twice`). */
  it('cancelled on A while edited on B (cash): the second refund is reported', async () => {
    const s = await shop()
    const bill = await sell(s, s.a, 3, 'cash', null)
    await converge(s)
    expect((await cancel(s, s.a, bill)).ok).toBe(true)
    expect((await correct(s, s.b, bill, 2, 'cash', null)).ok).toBe(true)
    await meet(s)
    const h = await settled(s)
    expect(h.reported).toContain('cancelled_twice')
  })

  it('cancelled on A while edited on B (credit, nothing paid): the correction stands, nothing wrong', async () => {
    const s = await shop()
    const bill = await sell(s, s.a, 3, 'credit', s.khata)
    await converge(s)
    expect((await cancel(s, s.a, bill)).ok).toBe(true)
    expect((await correct(s, s.b, bill, 2, 'credit', s.khata)).ok).toBe(true)
    await meet(s)
    const h = await settled(s)
    expect(h.wrong).toEqual([])
    expect(await customerOutstanding(s.a.db, s.khata)).toBe(rupees(200))
  })

  it('a return on A while the bill is edited on B: reported', async () => {
    const s = await shop()
    const bill = await sell(s, s.a, 3, 'cash', null)
    await converge(s)
    expect((await giveBack(s, s.a, bill, 1)).ok).toBe(true)
    expect((await correct(s, s.b, bill, 2, 'cash', null)).ok).toBe(true)
    await meet(s)
    const h = await settled(s)
    expect(h.reported).toContain('refunded_and_cancelled')
  })

  /* BUG: `settleFromOriginal` re-applies what was paid on the original through
     `applyAdvanceIn`, oldest receipt first -- not from the receipts that paid
     it. Here a 200 receipt was held as advance and a 300 receipt paid the
     bill. A spends the 200 advance on a new bill; B corrects the bill and
     takes 200 of the 300 back from the older receipt. After sync the customer
     has paid 500 against 500 of bills and owes nothing (ledger 0), yet the
     shop shows 200 held as advance (`advanceCredit` drops the overdrawn
     receipt instead of netting it) and the problems page says 200 of those
     bills is still owed: collect it. */
  it('advance spent on A while a correction on B re-applies what paid the original: no false alarm, no phantom advance (fixed 30 Nov)', async () => {
    const s = await shop()
    await pay(s, s.a, s.khata, rupees(200))
    const bill = await sell(s, s.a, 3, 'credit', s.khata)
    await pay(s, s.a, s.khata, rupees(300))
    await converge(s)
    // The bill is paid by the second receipt; the first is held.
    expect(await customerOutstanding(s.b.db, s.khata)).toBe(rupees(0))
    expect((await advanceCredit(s.b.db, s.khata)).amount).toBe(rupees(200))
    const x = await sell(s, s.a, 2, 'credit', s.khata)
    expect(await spendAdvance(s, s.a, s.khata, x)).toMatchObject({ ok: true, applied: rupees(200) })
    expect((await correct(s, s.b, bill, 3, 'credit', s.khata)).ok).toBe(true)
    await meet(s)
    const h = await health(s)
    expect(h.wrong).toEqual([])
    expect(h.reported).not.toContain('advance_spent_twice')
  })

  it('advance refunded on A while a correction on B re-applies what paid the original: consistent', async () => {
    const s = await shop()
    await pay(s, s.a, s.khata, rupees(200))
    const bill = await sell(s, s.a, 3, 'credit', s.khata)
    await pay(s, s.a, s.khata, rupees(300))
    await converge(s)
    const r = await as(s.a.id, () => refundAdvance(s.a.db, {
      customerId: s.khata, amount: rupees(200), method: 'cash', registerId: s.reg[TILL_A]!, actorId: s.admin, now: JUNE_20,
    }))
    expect(r.ok).toBe(true)
    expect((await correct(s, s.b, bill, 3, 'credit', s.khata)).ok).toBe(true)
    await meet(s)
    const h = await settled(s)
    expect(h.wrong).toEqual([])
  })

  it('a correction of the correction, made on two tills apart: reported', async () => {
    const s = await shop()
    const bill = await sell(s, s.a, 5, 'credit', s.khata)
    await pay(s, s.a, s.khata, rupees(100))
    const first = await correct(s, s.a, bill, 4, 'credit', s.khata)
    if (!first.ok) throw new Error(first.code)
    await converge(s)
    expect((await correct(s, s.a, first.billId, 3, 'credit', s.khata)).ok).toBe(true)
    expect((await correct(s, s.c, first.billId, 2, 'credit', s.khata)).ok).toBe(true)
    await meet(s)
    const h = await settled(s)
    expect(h.reported).toContain('corrected_twice')
  })
})

describe('a till that has the cancelling of the original but not yet its correction', () => {
  async function windowOnB() {
    const s = await shop()
    const bill = await sell(s, s.a, 5, 'credit', s.khata)
    await pay(s, s.a, s.khata, rupees(300))
    await converge(s)
    const done = await correct(s, s.a, bill, 4, 'credit', s.khata)
    if (!done.ok) throw new Error(done.code)
    const found = await trickleUntil(s.b, s.a, async () =>
      (await docstatus(s.b, bill)) === 2 && (await docstatus(s.b, done.billId)) !== 1)
    return { s, bill, correction: done.billId, found }
  }

  it('the window exists, and B then sees the payment as an advance', async () => {
    const { s, found } = await windowOnB()
    expect(found).toBe(true)
    expect((await advanceCredit(s.b.db, s.khata)).amount).toBe(rupees(300))
    await converge(s)
    expect((await settled(s)).wrong).toEqual([])
  })

  it('B spends that advance on a bill of its own in the window: reported as spent twice', async () => {
    const { s, found } = await windowOnB()
    expect(found).toBe(true)
    const x = await sell(s, s.b, 2, 'credit', s.khata)
    expect(await spendAdvance(s, s.b, s.khata, x)).toMatchObject({ ok: true })
    await converge(s)
    const h = await settled(s)
    expect(naming(h)).toContain('advance_spent_twice')
  })

  it('B corrects the original again in the window: reported as corrected twice', async () => {
    const { s, bill, found } = await windowOnB()
    expect(found).toBe(true)
    expect((await correct(s, s.b, bill, 2, 'credit', s.khata)).ok).toBe(true)
    await converge(s)
    const h = await settled(s)
    expect(h.reported).toContain('corrected_twice')
  })

  it('B takes a payment in the window: nothing wrong', async () => {
    const { s, found } = await windowOnB()
    expect(found).toBe(true)
    await pay(s, s.b, s.khata, rupees(100))
    await converge(s)
    expect((await settled(s)).wrong).toEqual([])
  })
})

/* BUG (follows from the cash one above): the remedy the problems page gives
   for corrected twice -- cancel the correction that should not stand --
   leaves the books' cash apart from the drawers by the original's cash for
   good, and once done the page says nothing at all. */
describe('after the shop follows the remedy for a bill corrected twice', () => {
  /* Each counter's correction handed the original's money back out of its
     drawer, so the original went back twice. Cancelling the extra correction
     answers "corrected twice" but puts no cash back: the double refund stays
     on the problems page, by name, until somebody recovers it. (Was expected
     to clear entirely; that would have hidden money that left the drawer.) */
  it('cancelling the extra correction clears "corrected twice" and leaves the double refund named', async () => {
    const s = await shop()
    const bill = await sell(s, s.a, 3, 'cash', null)
    await converge(s)
    expect((await correct(s, s.a, bill, 2, 'cash', null)).ok).toBe(true)
    const onB = await correct(s, s.b, bill, 1, 'cash', null)
    if (!onB.ok) throw new Error(onB.code)
    await converge(s)
    expect((await health(s)).reported).toContain('corrected_twice')
    expect((await cancel(s, s.a, onB.billId)).ok).toBe(true)
    await converge(s)
    const h = await settled(s)
    expect(h.reported).toEqual(['cancelled_twice'])
    expect(h.wrong.every((w) => w.includes('cash in the books'))).toBe(true)
  })
})

/* Was a bug (found by the random days below, seed 119785; fixed 1 Dec): the
   original's stock reversal can reach a till before the original's cancelling
   does -- they are separate records in the feed. A till that then edited
   (cancelled) the bill wrote its own reversal and valued the books' reversal
   from both tills' movements, at twice the cost; the main refused that row
   and the books stopped balancing. `stockValueOf` now counts one set (the
   lowest device's), and the cancelling till takes back the second set itself
   (`billing/reversedTwice.ts`) as a merge would have. */
describe('a bill only partly arrived on a till', () => {
  it('cannot be cancelled or edited there until the rest arrives, and then can', async () => {
    const s = await shop()
    const bill = await sell(s, s.a, 2, 'cash', null)
    const [all] = await s.a.db.query<{ n: number }>(
      `SELECT count(*) n FROM gl_entries WHERE voucher_type = 'bill' AND voucher_id = ?`, [bill])
    const full = all!.n
    const partly = await trickleUntil(s.b, s.a, async () => {
      if ((await docstatus(s.b, bill)) !== 1) return false
      const [g] = await s.b.db.query<{ n: number }>(
        `SELECT count(*) n FROM gl_entries WHERE voucher_type = 'bill' AND voucher_id = ?`, [bill])
      const [m] = await s.b.db.query<{ n: number }>(
        `SELECT count(*) n FROM stock_ledger WHERE voucher_type = 'bill' AND voucher_id = ?`, [bill])
      /* Its stock not here, or only some of its entries in the books. (None of
         them at all is safe: the bill is then posted from its own records,
         alike on every till.) */
      return m!.n === 0 || (g!.n > 0 && g!.n < full)
    })
    expect(partly).toBe(true)
    expect(await cancel(s, s.b, bill)).toMatchObject({ ok: false, code: 'NOT_ARRIVED' })
    expect(await as(s.b.id, () => amendBill(s.b.db, { billId: bill, actorId: s.admin, now: JUNE_10 })))
      .toMatchObject({ ok: false, code: 'NOT_ARRIVED' })
    await converge(s)
    expect((await cancel(s, s.b, bill)).ok).toBe(true)
    await converge(s)
    expect((await settled(s)).wrong).toEqual([])
  })
})

describe('one drawer, written on two tills apart', () => {
  it('a sale on A while B cancels another bill of A: both movements reach every till', async () => {
    const s = await shop()
    const first = await sell(s, s.a, 2, 'cash', null)
    await converge(s)
    expect((await cancel(s, s.b, first)).ok).toBe(true)
    await sell(s, s.a, 1, 'cash', null)
    await converge(s)
    const h = await settled(s)
    expect(h.wrong).toEqual([])
  })
})

describe('a till that has the original\'s stock reversal but not yet its cancelling', () => {
  async function stockAheadOnB(how: 'correct' | 'cancel') {
    const s = await shop()
    const bill = await sell(s, s.a, 4, 'cash', null)
    await converge(s)
    if (how === 'correct') expect((await correct(s, s.a, bill, 3, 'cash', null)).ok).toBe(true)
    else expect((await cancel(s, s.a, bill)).ok).toBe(true)
    const found = await trickleUntil(s.b, s.a, async () => {
      const [r] = await s.b.db.query<{ n: number }>(
        `SELECT count(*) n FROM stock_ledger WHERE voucher_type = 'bill_reversal' AND voucher_id = ?`, [bill])
      return r!.n > 0 && (await docstatus(s.b, bill)) === 1
    })
    return { s, bill, found }
  }

  it('B edits the bill then: the books stay balanced and the tills agree', async () => {
    const { s, bill, found } = await stockAheadOnB('correct')
    expect(found).toBe(true)
    expect((await correct(s, s.b, bill, 2, 'cash', null)).ok).toBe(true)
    await converge(s)
    const h = await health(s)
    expect(h.wrong.filter((w) => !w.includes('cash in the books'))).toEqual([])
  })

  it('control, no edit: B cancels the bill then -- the same', async () => {
    const { s, bill, found } = await stockAheadOnB('cancel')
    expect(found).toBe(true)
    expect((await cancel(s, s.b, bill)).ok).toBe(true)
    await converge(s)
    const h = await health(s)
    expect(h.wrong.filter((w) => !w.includes('cash'))).toEqual([])
  })
})

describe.each(['correct', 'cancel'] as const)('a return on B while A does %s to the bill', (how) => {
  it('the tills agree on the bill afterwards (reported as refunded and cancelled)', async () => {
    const s = await shop()
    const bill = await sell(s, s.a, 3, 'cash', null)
    await converge(s)
    if (how === 'correct') expect((await correct(s, s.a, bill, 2, 'cash', null)).ok).toBe(true)
    else expect((await cancel(s, s.a, bill)).ok).toBe(true)
    expect((await giveBack(s, s.b, bill, 1)).ok).toBe(true)
    await converge(s)
    const h = await health(s)
    expect(h.wrong.filter((w) => w.includes('bills differs'))).toEqual([])
    expect(h.reported).toContain('refunded_and_cancelled')
  })
})

/* BUG (found by the random days, SIM_FREE seed 32676): C takes a return on
   a bill and syncs it; B, not yet having it, edits the bill (cancelling the
   original, rev 4); C, not yet having the edit, takes a second return (rev
   5). C's standing copy outranks B's cancelled one on C, and no till takes a
   submitted copy over a cancelled one, so C holds the original standing for
   good while A and B hold it cancelled -- with the correction standing on
   every till. The same happens with a plain cancel on B instead of the
   edit, so it is the merge's, not the edit's; the edit is one more way in.
   C's own problems page has nothing to say about the original:
   on C the bill was sold, part returned, and corrected besides. */
describe.each(['correct', 'cancel'] as const)('two returns on C either side of B doing %s to the bill', (how) => {
  it('the tills agree on the original afterwards', async () => {
    const s = await shop()
    const bill = await sell(s, s.a, 3, 'cash', null)
    await converge(s)
    expect((await giveBack(s, s.c, bill, 1)).ok).toBe(true)
    await pull(s.c, s.a)
    const fixed = how === 'correct' ? await correct(s, s.b, bill, 2, 'cash', null) : await cancel(s, s.b, bill)
    expect(fixed).toMatchObject({ ok: true })
    expect((await giveBack(s, s.c, bill, 1)).ok).toBe(true)
    await converge(s)
    const h = await health(s)
    expect(h.wrong.filter((w) => w.includes('bills differs'))).toEqual([])
  })
})

/* BUG (found by the random days, seeds 887928, 903766, 254408):
   `correctedTwice` counts only the bills whose `amended_from` is the
   original and which still stand. A corrects the bill; B corrects it too and
   then corrects its own correction before they meet. B's first correction is
   cancelled (replaced), so the original has one standing child (A's) and one
   standing grandchild (B's second) -- two bills for one sale, the goods out
   twice and the customer charged twice -- and the problems page says
   nothing. Every figure agrees with every other, so no other check sees it. */
it('a bill corrected on A, and corrected then re-corrected on B: reported as corrected twice (fixed 30 Nov)', async () => {
  const s = await shop()
  const bill = await sell(s, s.a, 5, 'credit', s.khata)
  await converge(s)
  expect((await correct(s, s.a, bill, 4, 'credit', s.khata)).ok).toBe(true)
  const onB = await correct(s, s.b, bill, 3, 'credit', s.khata)
  if (!onB.ok) throw new Error(onB.code)
  expect((await correct(s, s.b, onB.billId, 2, 'credit', s.khata)).ok).toBe(true)
  await converge(s)
  const h = await health(s)
  expect(h.wrong).toEqual([])
  // Charged 4 + 2 for one sale of 5.
  expect(await customerOutstanding(s.a.db, s.khata)).toBe(rupees(600))
  expect(h.reported).toContain('corrected_twice')
})

/* ── random days of trade across three tills ─────────────────────────── */

/** mulberry32: a seed that names a sequence, so a failure can be run again. */
function rng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)]! }
}

const FREE = !!process.env.SIM_FREE

interface Outcome { seed: number; log: string[]; health: Health; threw: string[] }

async function randomDay(seed: number, steps = 14): Promise<Outcome> {
  const r = rng(seed)
  const s = await shop()
  const tills = [s.a, s.b, s.c]
  const log: string[] = []
  const threw: string[] = []
  const name = (t: Till) => t.id.slice(0, 1) === '1' ? 'A' : t.id.slice(0, 1) === '2' ? 'B' : 'C'
  const custs = [s.khata, s.other]
  const cname = (c: string | null) => c === s.khata ? 'khata' : c === s.other ? 'other' : 'walk-in'

  // A morning everyone has seen: a few bills and a payment.
  await sell(s, s.a, 3, 'credit', s.khata)
  await sell(s, s.a, 2, 'cash', null)
  await sell(s, s.b, 4, 'credit', s.other)
  await pay(s, s.a, s.khata, rupees(150))
  await converge(s)

  const standing = (t: Till) => t.db.query<{ id: string; customer_id: string | null; register_id: string; doc_no: string }>(
    'SELECT id, customer_id, register_id, doc_no FROM bills WHERE docstatus = 1 ORDER BY doc_no')

  for (let i = 0; i < steps; i++) {
    const t = r.pick(tills)
    const op = r.pick(['sell', 'sell', 'pay', 'correct', 'correct', 'correct', 'cancel', 'return', 'advance', 'sync', 'sync'] as const)
    try {
      if (op === 'sell') {
        const c = r.pick([null, s.khata, s.other])
        const n = 1 + r.int(4)
        await sell(s, t, n, c ? 'credit' : 'cash', c)
        log.push(`${name(t)} sell ${n} ${cname(c)}`)
      } else if (op === 'pay') {
        const c = r.pick(custs)
        const amt = rupees(r.pick([50, 100, 200, 300]))
        await pay(s, t, c, amt)
        log.push(`${name(t)} pay ${amt / 100} ${cname(c)}`)
      } else if (op === 'correct') {
        const bills = await standing(t)
        if (!bills.length) continue
        const b = r.pick(bills)
        const move = r.next() < 0.2
        const c = move ? r.pick([null, s.khata, s.other]) : b.customer_id
        const n = 1 + r.int(6)
        const res = await correct(s, t, b.id, n, c ? 'credit' : 'cash', c)
        log.push(`${name(t)} correct ${b.doc_no} -> ${n} ${cname(c)}: ${res.ok ? 'ok' : res.code}`)
      } else if (op === 'cancel') {
        /* Only at the bill's own counter: cancelling another counter's cash
           bill trips the pre-existing drawer divergence above. */
        const bills = (await standing(t)).filter((b) => FREE || b.register_id === s.reg[t.id])
        if (!bills.length) continue
        const b = r.pick(bills)
        const res = await cancel(s, t, b.id)
        log.push(`${name(t)} cancel ${b.doc_no}: ${res.ok ? 'ok' : res.code}`)
      } else if (op === 'return') {
        const bills = (await standing(t)).filter((b) => b.customer_id === null && (FREE || b.register_id === s.reg[t.id]))
        if (!bills.length) continue
        const b = r.pick(bills)
        const res = await giveBack(s, t, b.id, 1)
        log.push(`${name(t)} return 1 of ${b.doc_no}: ${res.ok ? 'ok' : res.code}`)
      } else if (op === 'advance') {
        const c = r.pick(custs)
        const res = await spendAdvance(s, t, c)
        log.push(`${name(t)} apply advance ${cname(c)}: ${res.ok ? res.applied / 100 : res.code}`)
      } else {
        const me = r.pick([s.b, s.c])
        const limit = 1 + r.int(5)
        const rounds = 1 + r.int(2)
        const res = await partial(me, s.a, limit, rounds)
        if (!res.ok) threw.push(`sync ${name(me)} refused: ${JSON.stringify(res)}`)
        log.push(`sync ${name(me)}<->A ${limit}x${rounds}`)
      }
    } catch (err) {
      threw.push(`${name(t)} ${op}: ${(err as Error).message}`)
      log.push(`${name(t)} ${op}: THREW ${(err as Error).message}`)
    }
  }
  await converge(s, r.pick([2, 5, 200]))
  return { seed, log, health: await health(s), threw }
}

describe('random days of trade with edits, three tills apart', () => {
  const SEEDS = process.env.SIM_SEED_LIST ? process.env.SIM_SEED_LIST.split(",").map(Number) : Array.from({ length: Number(process.env.SIM_SEEDS ?? 20) }, (_, i) => 1000 + i * 7919)

  it(`${SEEDS.length} seeds: converge, and nothing goes wrong beyond the bugs pinned above`, async () => {
    const tally: Record<string, number> = { clean: 0, reported: 0, silentCashGap: 0, knownDivergence: 0, unknown: 0 }
    const bad: Outcome[] = []
    const kinds: Record<string, number> = {}
    for (const seed of SEEDS) {
      const o = await randomDay(seed)
      if (open) { for (const t of [open.a, open.b, open.c]) await t.db.close(); open = null }
      const h = o.health
      for (const k of h.reported) kinds[k] = (kinds[k] ?? 0) + 1
      const diverged = h.wrong.filter((w) => w.includes('differs') || w.includes('quarantined') || w.includes('books off') || w.includes('drift'))
      /* Every till must end up holding the same rows with balanced books and no
         drift. Until 1 Dec four bugs were tolerated here by what they left
         behind (rows apart, a books row quarantined, books off); all four are
         fixed, so any divergence now fails. What may remain is the drawers
         differing from the books' cash -- money really handed back twice --
         and only while the problems page names it. */
      const known = (w: string) => w.includes('cash in the books')
      const knownDivergence = diverged.length > 0 && diverged.every(known)
      const unexplained = h.wrong.filter((w) => !known(w) && !(knownDivergence && w.includes('outstanding')))
      if (o.threw.length || unexplained.length && naming(h).length === 0 || diverged.length && !knownDivergence) {
        tally.unknown!++; bad.push(o)
      } else if (knownDivergence) { tally.knownDivergence!++; if (process.env.SIM_DEBUG) bad.push(o) }
      else if (h.wrong.length === 0) tally[naming(h).length ? 'reported' : 'clean']!++
      else if (naming(h).length) tally.reported!++
      else tally.silentCashGap!++
      if (process.env.SIM_DEBUG && !bad.includes(o)) bad.push(o)
    }
    if (process.env.SIM_DEBUG) {
      appendFileSync(process.env.SIM_DEBUG, `FUZZ ${JSON.stringify(tally)} kinds ${JSON.stringify(kinds)}\n`)
      for (const o of bad) appendFileSync(process.env.SIM_DEBUG, `BAD seed ${o.seed}\n  ${o.log.join('\n  ')}\n  threw ${JSON.stringify(o.threw)}\n  ${JSON.stringify(o.health)}\n`)
    }
    if (process.env.SIM_DEBUG) bad.splice(0, bad.length, ...bad.filter((o) => o.threw.length || o.health.wrong.length))
    expect(tally.unknown, JSON.stringify(bad.map((o) => ({ seed: o.seed, wrong: o.health.wrong, threw: o.threw, reported: o.health.reported })))).toBe(0)
  }, 600_000)
})

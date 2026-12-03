import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { handleSyncRequest, offerPairing, withdrawPairing } from '../src/services/syncServer.js'
import { httpTransport, pairWith, pairedPeers } from '../src/services/syncClient.js'
import { forgetNonces } from '../src/services/syncAuth.js'
import { syncWith } from '../src/services/sync.js'
import { pruneAcknowledged } from '../src/services/sync/peers.js'
import { setDeviceId, deviceId } from '../src/device.js'
import { setClock } from '../src/clock.js'
import { useLicenceKeys } from '../src/services/licence.js'
import { createBill, submitBill } from '../src/services/billing.js'
import { getOrOpenSession } from '../src/services/cash.js'
import { createRegister } from '../src/services/registers.js'
import { createStockEntry, submitStockEntry } from '../src/services/stockEntry.js'
import { createRole, deleteRole } from '../src/services/roles.js'
import { closeBooks } from '../src/services/books.js'
import { findDiscrepancies } from '../src/services/discrepancies.js'
import { setSetting, getSetting } from '../src/services/bootstrap.js'
import { rupees } from '../src/money.js'
import { fromUnits } from '../src/quantity.js'
import type { SqlDriver } from '../src/db/driver.js'
import { freshDb, emptyDb, makeProduct, makeCustomer } from './helpers.js'
import { TEST_KEYS, licenseTill } from './licenceHelper.js'

/**
 * A till away for a week, a month, a season or a year, then back.
 *
 * Two ways to be away, which are not the same problem:
 *
 *   - switched off: the shop trades on without it, and when it comes back it
 *     must take everything it missed, deletions included;
 *   - cut off but working: it bills on its own the whole time, the shop bills
 *     without it, and when the line comes back both halves must merge.
 *
 * Over real HTTP between two tills, the main and a counter, with the clock moved
 * forward a day at a time. What must hold afterwards: the same rows on both,
 * balanced books, nothing on the Problems page that was not put there on
 * purpose. What is measured: how many rounds and records the return took.
 *
 * The scale is kept small enough for every `npm test`. `LONG_SLEEP_DAYS` and
 * `LONG_SLEEP_BILLS` (per day) run one bigger shop on demand, for the numbers.
 */

vi.setConfig({ testTimeout: 600_000 })
beforeAll(() => { useLicenceKeys(TEST_KEYS) })

const TILL_A = '1111aaaa-1111-4111-8111-111111111111'
const TILL_B = '2222bbbb-2222-4222-8222-222222222222'
const DAY = 24 * 60 * 60 * 1000
const START = Date.parse('2026-01-05T04:30:00Z') // 10:00 IST

interface Till { name: 'A' | 'B'; id: string; db: SqlDriver; register: string; server: Server; url: string }
interface Shop { a: Till; b: Till; admin: string; pen: string; khata: string }

let now = START
const open: Shop[] = []
afterEach(async () => {
  setClock(null)
  setDeviceId(null)
  for (const s of open.splice(0)) {
    for (const t of [s.a, s.b]) {
      await new Promise<void>((r) => t.server.close(() => r()))
      await t.db.close()
    }
  }
})

async function as<T>(t: Pick<Till, 'id'>, fn: () => Promise<T>): Promise<T> {
  const before = deviceId()
  setDeviceId(t.id)
  try { return await fn() } finally { setDeviceId(before) }
}

function listen(t: Omit<Till, 'server' | 'url'>): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += String(c) })
    req.on('end', () => {
      void (async () => {
        try {
          const answer = await as(t, () => handleSyncRequest(t.db, {
            path: req.url ?? '/', body, auth: (req.headers['x-shopos-auth'] as string | undefined) ?? null,
          }, undefined, { keys: TEST_KEYS }))
          res.writeHead(answer.status, { 'content-type': 'application/json' })
          res.end(answer.body)
        } catch (err) {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ code: 'SERVER_ERROR', message: String(err) }))
        }
      })()
    })
  })
  return new Promise((done) => server.listen(0, '127.0.0.1', () =>
    done({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })))
}

async function shop(): Promise<Shop> {
  now = START
  setClock(() => now)
  withdrawPairing()
  forgetNonces()
  const fx = await freshDb()
  await licenseTill(fx.db)
  const a0 = { name: 'A' as const, id: TILL_A, db: fx.db, register: fx.seed.registerId }
  const b0 = { name: 'B' as const, id: TILL_B, db: await emptyDb(), register: '' }
  const a: Till = Object.assign(a0, await listen(a0))
  const b: Till = Object.assign(b0, await listen(b0))
  await as(b, () => pairWith(b.db, a.url, offerPairing(), 'Back counter'))
  let pen = '', khata = ''
  await as(a, async () => {
    await a.db.execute(`UPDATE registers SET claimed_by = ? WHERE id = ?`, [TILL_A, a.register])
    const r = await createRegister(a.db, { name: 'Back counter', prefix: 'BC', actorId: fx.adminId })
    if (!r.ok) throw new Error(r.code)
    b.register = r.registerId
    await a.db.execute(`UPDATE registers SET claimed_by = ? WHERE id = ?`, [TILL_B, r.registerId])
    pen = await makeProduct(a.db, { name: 'Pen', baseRate: rupees(20), taxRateBp: 1800 })
    const e = await createStockEntry(a.db, {
      entryType: 'purchase', lines: [{ productId: pen, qty: fromUnits(100_000), unitCost: rupees(10) }],
      supplierName: 'Acme', actorId: fx.adminId, now: new Date(now), postingDate: '2026-01-05',
    })
    if (!e.ok) throw new Error(e.code)
    const s = await submitStockEntry(a.db, { entryId: e.entryId, actorId: fx.adminId, now: new Date(now) })
    if (!s.ok) throw new Error(s.code)
    khata = await makeCustomer(a.db, 'Khata')
  })
  const s: Shop = { a, b, admin: fx.adminId, pen, khata }
  open.push(s)
  await catchUp(s)
  for (const t of [a, b]) await as(t, () => getOrOpenSession(t.db, { registerId: t.register, userId: fx.adminId, now: new Date(now) }))
  await catchUp(s)
  return s
}

/** B asks A once, as its loop does every few seconds. */
async function round(s: Shop) {
  const [peer] = await as(s.b, () => pairedPeers(s.b.db))
  return as(s.b, () => syncWith(s.b.db, httpTransport(peer!), s.b.register))
}

/** Rounds until nothing moves, as the loop would over a minute or two. Counts them. */
async function catchUp(s: Shop): Promise<{ rounds: number; ms: number }> {
  const t0 = performance.now()
  let rounds = 0
  for (; rounds < 400; rounds++) {
    const r = await round(s)
    if (!r.ok) throw new Error(`sync refused: ${JSON.stringify(r)}`)
    const moved = (r.received ?? 0) + (r.sent ?? 0)
    if (moved === 0 && !r.more) break
  }
  return { rounds: rounds + 1, ms: Math.round(performance.now() - t0) }
}

async function sell(s: Shop, t: Till, units: number, credit: boolean) {
  await as(t, async () => {
    const d = await createBill(t.db, {
      registerId: t.register, ...(credit ? { customerId: s.khata } : {}),
      lines: [{ productId: s.pen, qty: fromUnits(units) }], actorId: s.admin, now: new Date(now),
    })
    if (!d.ok) throw new Error(`${t.name} bill: ${d.code}`)
    const done = await submitBill(t.db, {
      billId: d.billId, payments: [{ method: credit ? 'credit' : 'cash', amount: d.grandTotal }], actorId: s.admin, now: new Date(now),
    })
    if (!done.ok) throw new Error(`${t.name} submit: ${done.code}`)
  })
}

/** `days` of trade, the clock moving a day at a time, on the tills named. */
async function trade(s: Shop, days: number, billsPerDay: number, tills: Till[]) {
  for (let d = 0; d < days; d++) {
    now += DAY
    for (const t of tills) for (let i = 0; i < billsPerDay; i++) await sell(s, t, 1 + (i % 3), i % 4 === 0)
    /* As the app does: a till's loop prunes its own feed after each round
       (`syncLoop.ts`), and the main, which dials nobody, never prunes. A till
       that is switched off runs no loop at all. */
    if (tills.includes(s.b)) await as(s.b, () => pruneAcknowledged(s.b.db, now))
  }
}

const COMPARED = ['bills', 'bill_items', 'bill_payments', 'gl_entries', 'stock_ledger', 'customers', 'products', 'roles', 'settings'] as const

async function differences(s: Shop): Promise<string[]> {
  const out: string[] = []
  for (const table of COMPARED) {
    // raw: whole rows, every column, so anything the two disagree on shows.
    /* Settings by key and value: each till writes the shop's defaults when its
       database is made, the same values at its own moment, so the stamps
       differ and mean nothing. */
    const read = async (t: Till) => (await t.db.query<Record<string, unknown>>(
      table === 'settings' ? `SELECT key, value FROM settings` : `SELECT * FROM ${table}`))
      .filter((r) => table !== 'settings' || !LOCAL_SETTING.test(String(r['key'])))
      .map((r) => JSON.stringify(Object.keys(r).sort().map((k) => [k, r[k]]))).sort()
    const [x, y] = [await read(s.a), await read(s.b)]
    if (JSON.stringify(x) !== JSON.stringify(y)) {
      const ys = new Set(y); const xs = new Set(x)
      const only = (rows: string[], other: Set<string>) => rows.filter((r) => !other.has(r))
      const keyOf = (r: string) => table === 'settings' ? ` [${(JSON.parse(r) as [string, unknown][]).find(([k]) => k === 'key')?.[1]}]` : ''
      out.push(`${table}: ${only(x, ys).length} only on A${only(x, ys).slice(0, 6).map(keyOf).join('')}, ${only(y, xs).length} only on B${only(y, xs).slice(0, 6).map(keyOf).join('')}`)
    }
  }
  return out
}
/** Settings that are each till's own and never travel. */
const LOCAL_SETTING = /^(device_|this_till|sync_)/

async function problems(s: Shop): Promise<string[]> {
  const out: string[] = []
  for (const t of [s.a, s.b]) {
    for (const p of await findDiscrepancies(t.db)) out.push(`${t.name}: ${p.kind}: ${p.title}`)
  }
  return out
}

describe('a till switched off while the shop trades on', () => {
  for (const days of [7, 29, 31, 90, 365]) {
    it(`comes back after ${days} days with everything, deletions included`, async () => {
      const s = await shop()
      // Something the shop removes while B is away: a role, and a setting.
      const role = await as(s.a, () => createRole(s.a.db, { name: 'Weekend help', actorId: s.admin })) as { ok: boolean; roleId?: string }
      await as(s.a, () => setSetting(s.a.db, 'receipt_footer', 'Thank you'))
      await catchUp(s)

      await trade(s, days, days > 90 ? 1 : 3, [s.a])
      await as(s.a, () => deleteRole(s.a.db, { roleId: role.roleId!, actorId: s.admin }))
      await as(s.a, () => s.a.db.execute(`DELETE FROM settings WHERE key = 'receipt_footer'`))

      const back = await catchUp(s)
      expect(await differences(s), `after ${days} days away`).toEqual([])
      expect(await problems(s)).toEqual([])
      expect(await s.b.db.get(`SELECT id FROM roles WHERE id = ?`, [role.roleId!]), 'the removed role is gone on B').toBeUndefined()
      expect(await as(s.b, () => getSetting(s.b.db, 'receipt_footer')), 'the removed setting is gone on B').toBeNull()
      const bills = (await s.a.db.get<{ n: number }>(`SELECT count(*) AS n FROM bills`))!.n
      console.log(`switched off ${days} days, ${bills} bills on the main: back in ${back.rounds} round(s), ${back.ms} ms`)
    })
  }
})

describe('a till cut off but billing, while the shop bills without it', () => {
  for (const days of [7, 31, 90]) {
    it(`merges ${days} days of both counters' bills`, async () => {
      const s = await shop()
      await trade(s, days, 2, [s.a, s.b])
      const back = await catchUp(s)
      expect(await differences(s), `after ${days} days apart`).toEqual([])
      expect(await problems(s)).toEqual([])
      const fromB = (await s.a.db.get<{ n: number }>(`SELECT count(*) AS n FROM bills WHERE register_id = ?`, [s.b.register]))!.n
      expect(fromB).toBe(days * 2)
      console.log(`cut off ${days} days, both billing: ${fromB} bills from B merged in ${back.rounds} round(s), ${back.ms} ms`)
    })
  }

  it('says so when its bills land in books the owner closed while it was away', async () => {
    /* The owner closes November on the 5th of December. A counter that was cut
       off billed through November, and its bills arrive on the 10th, dated
       inside the closed books. Sync cannot refuse them -- they are real sales,
       and refusing would lose them -- but the closed figures have changed, and
       someone has to be told. */
    const s = await shop()
    await trade(s, 20, 2, [s.a, s.b])
    await as(s.a, () => closeBooks(s.a.db, { through: '2026-01-20', actorId: s.admin, now: new Date(now) }))
    await catchUp(s)
    const late = await problems(s)
    console.log(`books closed while cut off: Problems page says ${JSON.stringify(late)}`)
    expect(late.some((p) => /closed/i.test(p)), 'nothing tells the owner that closed books changed').toBe(true)
  })
})

describe('the reseed path, when a feed has been pruned past a returning till', () => {
  it('sends the whole shop again, and says what a deletion cannot carry', async () => {
    /* The one-main shop never prunes the main's feed (see `trade`), so this
       path is only reached by a layout that does. Forced here so it is known
       to work, and so its one limit is written down where it is tested. */
    const s = await shop()
    const role = await as(s.a, () => createRole(s.a.db, { name: 'Weekend help', actorId: s.admin })) as { ok: boolean; roleId?: string }
    await catchUp(s)
    await trade(s, 40, 2, [s.a])
    await as(s.a, () => deleteRole(s.a.db, { roleId: role.roleId!, actorId: s.admin }))
    const head = (await s.a.db.get<{ m: number }>(`SELECT max(seq) AS m FROM change_feed`))!.m
    await as(s.a, () => s.a.db.execute(`DELETE FROM change_feed WHERE seq <= ?`, [head]))
    await as(s.a, () => s.a.db.execute(`UPDATE sync_state SET pruned_through = ? WHERE id = 1`, [head]))

    const back = await catchUp(s)
    const diff = await differences(s)
    console.log(`reseed after 40 days: ${back.rounds} round(s), ${back.ms} ms; still different: ${JSON.stringify(diff)}`)
    expect(diff.filter((d) => !d.startsWith('roles:')), 'everything but the deletion arrives').toEqual([])
    expect(await s.b.db.get(`SELECT id FROM roles WHERE id = ?`, [role.roleId!]), 'a deletion cannot be sent again').toBeDefined()
  })
})

const BIG_DAYS = Number(process.env.LONG_SLEEP_DAYS ?? 0)
describe.skipIf(!BIG_DAYS)('one bigger shop, on demand', () => {
  it(`switched off ${BIG_DAYS} days at ${process.env.LONG_SLEEP_BILLS ?? 20} bills a day`, async () => {
    const s = await shop()
    const perDay = Number(process.env.LONG_SLEEP_BILLS ?? 20)
    const t0 = performance.now()
    await trade(s, BIG_DAYS, perDay, [s.a])
    const traded = Math.round(performance.now() - t0)
    const feed = (await s.a.db.get<{ n: number }>(`SELECT count(*) AS n FROM change_feed`))!.n
    const back = await catchUp(s)
    expect(await differences(s)).toEqual([])
    console.log(`BIG: ${BIG_DAYS} days x ${perDay} bills = ${BIG_DAYS * perDay} bills (made in ${traded} ms); main feed ${feed} entries; back in ${back.rounds} rounds, ${back.ms} ms`)
  })
})

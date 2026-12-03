import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { handleSyncRequest, offerPairing, withdrawPairing } from '../src/services/syncServer.js'
import { httpTransport, pairWith, pairedPeers } from '../src/services/syncClient.js'
import { forgetNonces } from '../src/services/syncAuth.js'
import { syncWith } from '../src/services/sync.js'
import { setDeviceId, deviceId } from '../src/device.js'
import { setClock } from '../src/clock.js'
import { createBill, submitBill } from '../src/services/billing.js'
import { getOrOpenSession } from '../src/services/cash.js'
import { createRegister } from '../src/services/registers.js'
import { createStockEntry, submitStockEntry } from '../src/services/stockEntry.js'
import { rupees } from '../src/money.js'
import { fromUnits } from '../src/quantity.js'
import type { SqlDriver } from '../src/db/driver.js'
import { freshDb, emptyDb, makeProduct, makeCustomer } from './helpers.js'
import { TEST_KEYS, licenseTill } from './licenceHelper.js'

/**
 * A shop of two tills over real HTTP: A the main, B a counter joined to it by
 * its pairing code, each answering through `handleSyncRequest` on its own port,
 * a drawer open on each, a product in stock and a credit customer. The clock is
 * `time.now`, which a test moves.
 *
 * Shared by the tests that need the real sync path between a main and a
 * counter rather than the in-process wire of `twoTills.ts`: `longSleep`,
 * `mainFirst`. Call `useLicenceKeys(TEST_KEYS)` once and `closeShops()` after
 * each test.
 */

export const TILL_A = '1111aaaa-1111-4111-8111-111111111111'
export const TILL_B = '2222bbbb-2222-4222-8222-222222222222'
export const START = Date.parse('2026-01-05T04:30:00Z') // 10:00 IST

export interface Till { name: 'A' | 'B'; id: string; db: SqlDriver; register: string; server: Server; url: string }
export interface Shop { a: Till; b: Till; admin: string; pen: string; khata: string }

/** The shop's clock: tests move `time.now` and every service sees it. */
export const time = { now: START }
const open: Shop[] = []
/** Closes every shop opened since the last call: the ports and the databases. */
export async function closeShops(): Promise<void> {
  setClock(null)
  setDeviceId(null)
  for (const s of open.splice(0)) {
    for (const t of [s.a, s.b]) {
      await new Promise<void>((r) => t.server.close(() => r()))
      await t.db.close()
    }
  }
}

export async function as<T>(t: Pick<Till, 'id'>, fn: () => Promise<T>): Promise<T> {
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

export async function shopOverHttp(): Promise<Shop> {
  time.now = START
  setClock(() => time.now)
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
      supplierName: 'Acme', actorId: fx.adminId, now: new Date(time.now), postingDate: '2026-01-05',
    })
    if (!e.ok) throw new Error(e.code)
    const s = await submitStockEntry(a.db, { entryId: e.entryId, actorId: fx.adminId, now: new Date(time.now) })
    if (!s.ok) throw new Error(s.code)
    khata = await makeCustomer(a.db, 'Khata')
  })
  const s: Shop = { a, b, admin: fx.adminId, pen, khata }
  open.push(s)
  await catchUp(s)
  for (const t of [a, b]) await as(t, () => getOrOpenSession(t.db, { registerId: t.register, userId: fx.adminId, now: new Date(time.now) }))
  await catchUp(s)
  return s
}

/** B asks A once, as its loop does every few seconds. */
export async function round(s: Shop) {
  const [peer] = await as(s.b, () => pairedPeers(s.b.db))
  return as(s.b, () => syncWith(s.b.db, httpTransport(peer!), s.b.register))
}

/** Rounds until nothing moves, as the loop would over a minute or two. Counts them. */
export async function catchUp(s: Shop): Promise<{ rounds: number; ms: number }> {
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

export async function sell(s: Shop, t: Till, units: number, credit: boolean) {
  await as(t, async () => {
    const d = await createBill(t.db, {
      registerId: t.register, ...(credit ? { customerId: s.khata } : {}),
      lines: [{ productId: s.pen, qty: fromUnits(units) }], actorId: s.admin, now: new Date(time.now),
    })
    if (!d.ok) throw new Error(`${t.name} bill: ${d.code}`)
    const done = await submitBill(t.db, {
      billId: d.billId, payments: [{ method: credit ? 'credit' : 'cash', amount: d.grandTotal }], actorId: s.admin, now: new Date(time.now),
    })
    if (!done.ok) throw new Error(`${t.name} submit: ${done.code}`)
  })
}


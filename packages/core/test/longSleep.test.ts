import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest'
import { pruneAcknowledged } from '../src/services/sync/peers.js'
import { useLicenceKeys } from '../src/services/licence.js'
import { createRole, deleteRole } from '../src/services/roles.js'
import { closeBooks } from '../src/services/books.js'
import { findDiscrepancies } from '../src/services/discrepancies.js'
import { setSetting, getSetting } from '../src/services/bootstrap.js'
import { TEST_KEYS } from './licenceHelper.js'
import { time, as, shopOverHttp as shop, catchUp, sell, closeShops, type Shop, type Till } from './httpShop.js'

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
afterEach(closeShops)
const DAY = 24 * 60 * 60 * 1000

/** `days` of trade, the clock moving a day at a time, on the tills named. */
async function trade(s: Shop, days: number, billsPerDay: number, tills: Till[]) {
  for (let d = 0; d < days; d++) {
    time.now += DAY
    for (const t of tills) for (let i = 0; i < billsPerDay; i++) await sell(s, t, 1 + (i % 3), i % 4 === 0)
    /* As the app does: a till's loop prunes its own feed after each round
       (`syncLoop.ts`), and the main, which dials nobody, never prunes. A till
       that is switched off runs no loop at all. */
    if (tills.includes(s.b)) await as(s.b, () => pruneAcknowledged(s.b.db, time.now))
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
    await as(s.a, () => closeBooks(s.a.db, { through: '2026-01-20', actorId: s.admin, now: new Date(time.now) }))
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

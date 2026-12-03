import { describe, it, expect, afterEach, beforeAll } from 'vitest'
import { useLicenceKeys } from '../src/services/licence.js'
import { readyToUpdate } from '../src/services/readiness.js'
import { TEST_KEYS } from './licenceHelper.js'
import { as, shopOverHttp, catchUp, sell, closeShops, time } from './httpShop.js'

/**
 * "Ready to update?" on a main and a counter over real sync.
 *
 * What stops: a damaged file, books that do not balance, changes not yet sent
 * to the other till, records set aside. What only warns: a till not heard from
 * in a day, things on the Problems page.
 */

beforeAll(() => { useLicenceKeys(TEST_KEYS) })
afterEach(closeShops)

const levels = (r: Awaited<ReturnType<typeof readyToUpdate>>) => Object.fromEntries(r.items.map((i) => [i.key, i.level]))

describe('ready to update', () => {
  it('is ready on both tills of a shop that has just synced', async () => {
    const s = await shopOverHttp()
    for (const t of [s.a, s.b]) {
      const r = await as(t, () => readyToUpdate(t.db))
      expect(r.ready, JSON.stringify(r.items)).toBe(true)
      expect(levels(r)).toEqual({ database: 'ok', books: 'ok', sync: 'ok', problems: 'ok' })
    }
  })

  it('stops a counter holding bills it has not sent, until it has', async () => {
    const s = await shopOverHttp()
    await sell(s, s.b, 2, false)
    const before = await as(s.b, () => readyToUpdate(s.b.db))
    expect(before.ready).toBe(false)
    expect(before.items.find((i) => i.key === 'sync')?.says).toMatch(/^Not caught up with /)

    await catchUp(s)
    expect((await as(s.b, () => readyToUpdate(s.b.db))).ready).toBe(true)
  })

  it('only warns about a till not heard from in a day', async () => {
    const s = await shopOverHttp()
    time.now += 2 * 24 * 60 * 60 * 1000
    const r = await as(s.b, () => readyToUpdate(s.b.db))
    expect(r.ready).toBe(true)
    expect(levels(r)['sync']).toBe('warn')
  })

  it('stops on books that do not balance, and on records set aside', async () => {
    const s = await shopOverHttp()
    await s.a.db.execute(
      `INSERT INTO gl_entries (id, posting_date, account, debit, credit, voucher_type, voucher_id, is_reversal, created_at)
       VALUES ('lopsided', '2026-01-05', 'cash', 100, 0, 'stock_entry', (SELECT id FROM stock_entries LIMIT 1), 0, ?)`, [new Date().toISOString()])
    await s.a.db.execute(
      `INSERT INTO sync_quarantine (id, at, table_name, row_id, op, reason, record, acknowledged)
       VALUES ('q1', ?, 'products', 'p1', 'upsert', 'test', '{}', 0)`, [new Date().toISOString()])
    const r = await as(s.a, () => readyToUpdate(s.a.db))
    expect(r.ready).toBe(false)
    expect(levels(r)['books']).toBe('stop')
    expect(levels(r)['set_aside']).toBe('stop')
  })
})

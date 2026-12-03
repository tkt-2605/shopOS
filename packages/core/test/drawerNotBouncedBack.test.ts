import { describe, it, expect, afterEach } from 'vitest'
import { rupees } from '../src/money.js'
import { recordPayment } from '../src/services/payments.js'
import { getOrOpenSession } from '../src/services/cash.js'
import { createRegister } from '../src/services/registers.js'
import { setDeviceId } from '../src/device.js'
import { freshDb, emptyDb, makeCustomer } from './helpers.js'
import { as, pull, TILL_A, TILL_B, type Till } from './twoTills.js'

/**
 * A counter's own drawer, merged at the main, must not come back to it as the
 * main's edit.
 *
 * Cash movements merge by union across tills (`UNION_LINES`, sync/record.ts).
 * The main used to pass every merge on as its own change, so a counter that
 * took cash, synced, and took more cash before the next round was sent its own
 * drawer back as an edit from the main -- and logged "an edit is being dropped"
 * for a drawer only it had ever written. Nothing was lost; the Problems page
 * cried wolf. Found by the release-pair test on 3 Dec, three times in one day.
 *
 * A merge that left the main holding lines the counter lacks still goes back
 * as the main's: that is the case the rule was made for (seed 942573511).
 */

const NOW = new Date('2026-06-10T10:00:00')
const opened: Till[] = []
afterEach(async () => {
  setDeviceId(null)
  for (const t of opened.splice(0)) await t.db.close()
})

describe("a counter's own drawer, through the main", () => {
  it('comes back as nobody else’s edit, however much cash it takes between rounds', async () => {
    const fx = await freshDb()
    const a: Till = { id: TILL_A, db: fx.db }
    const b: Till = { id: TILL_B, db: await emptyDb() }
    opened.push(a, b)

    let counter = ''
    let khata = ''
    await as(TILL_A, async () => {
      const r = await createRegister(a.db, { name: 'Back counter', prefix: 'BC', actorId: fx.adminId })
      if (!r.ok) throw new Error(r.code)
      counter = r.registerId
      await a.db.execute(`UPDATE registers SET claimed_by = ? WHERE id = ?`, [TILL_B, counter])
      khata = await makeCustomer(a.db, 'Khata')
    })
    await pull(b, a)
    await as(TILL_B, () => getOrOpenSession(b.db, { registerId: counter, userId: fx.adminId, now: NOW }))
    await pull(b, a)

    const takeCash = (amount: number) => as(TILL_B, async () => {
      const r = await recordPayment(b.db, { customerId: khata, amount: rupees(amount), method: 'cash', registerId: counter, actorId: fx.adminId, now: NOW })
      if (!r.ok) throw new Error(r.code)
    })

    for (const amount of [100, 50, 200, 75]) {
      await takeCash(amount)
      await pull(b, a)
      await takeCash(10)
    }
    await pull(b, a)
    await pull(b, a)

    for (const t of [a, b]) {
      const dropped = await t.db.query<{ table_name: string }>(`SELECT table_name FROM sync_conflicts`)
      expect(dropped, `${t.id.slice(0, 4)} logged edits as dropped`).toEqual([])
    }
    const moves = async (t: Till) => (await t.db.query<{ id: string }>(
      `SELECT m.id FROM cash_movements m JOIN cash_sessions s ON s.id = m.session_id WHERE s.register_id = ? ORDER BY m.id`, [counter])).map((r) => r.id)
    expect(await moves(a)).toEqual(await moves(b))
    expect((await moves(b)).length).toBe(8)
  })
})

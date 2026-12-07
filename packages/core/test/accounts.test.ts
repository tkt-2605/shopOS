import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { listAccounts, addAccount, saveAccount } from '../src/services/accounts.js'
import { ACCOUNTS } from '../src/domain/ledger.js'
import { createUser } from '../src/services/auth.js'
import { PermissionError } from '../src/integrity/permissions.js'
import { pointsAtNothing } from '../src/services/discrepancies/pointsAtNothing.js'
import { freshDb, type Fixture } from './helpers.js'

/** The accounts the books post to, as rows (089), and the shop's own. */

let fx: Fixture
beforeEach(async () => { fx = await freshDb() })
afterEach(async () => { await fx.db.close() })
const admin = () => ({ actorId: fx.adminId })

describe('the accounts', () => {
  it('start as the 23 the books have always used, alike in code and in the database', async () => {
    const rows = await listAccounts(fx.db)
    expect(rows.filter((r) => r.builtIn).map((r) => [r.id, r.name, r.kind]).sort())
      .toEqual(Object.entries(ACCOUNTS).map(([k, a]) => [k, a.name, a.kind]).sort())
    expect(rows.every((r) => r.isActive)).toBe(true)
  })

  it('take one of the shop’s own, which can be switched off', async () => {
    const made = await addAccount(fx.db, admin(), { name: ' Rent ', kind: 'expense' })
    expect(made.ok).toBe(true)
    if (!made.ok) return
    expect((await listAccounts(fx.db)).find((r) => r.id === made.accountId)).toMatchObject({ name: 'Rent', builtIn: false })
    expect(await saveAccount(fx.db, admin(), { accountId: made.accountId, isActive: false })).toEqual({ ok: true, accountId: made.accountId })
  })

  it('let a built-in be renamed and never switched off', async () => {
    expect((await saveAccount(fx.db, admin(), { accountId: 'upi', name: 'HDFC current' })).ok).toBe(true)
    expect(await saveAccount(fx.db, admin(), { accountId: 'upi', isActive: false })).toEqual({ ok: false, code: 'BUILT_IN' })
    expect((await listAccounts(fx.db)).find((r) => r.id === 'upi')?.name).toBe('HDFC current')
  })

  it('refuse no name and a kind that is not one of the five', async () => {
    expect(await addAccount(fx.db, admin(), { name: '  ', kind: 'expense' })).toEqual({ ok: false, code: 'NO_NAME' })
    expect(await addAccount(fx.db, admin(), { name: 'X', kind: 'cost' as 'expense' })).toEqual({ ok: false, code: 'BAD_KIND' })
  })

  it('are changed only with Settings’ write', async () => {
    const made = await createUser(fx.db, { username: 'cashier', password: 'counter-9', roleId: fx.seed.roleIds['Cashier']!, actorId: fx.adminId })
    if (!made.ok) throw new Error(made.code)
    await expect(addAccount(fx.db, { actorId: made.userId }, { name: 'Rent', kind: 'expense' })).rejects.toThrow(PermissionError)
  })

  it('are where every posting in the books points, and the Problems page says when one does not', async () => {
    expect((await pointsAtNothing(fx.db)).filter((d) => JSON.stringify(d).includes('an account'))).toEqual([])
    await fx.db.execute(
      `INSERT INTO gl_entries (id, posting_date, account, debit, credit, voucher_type, voucher_id, is_reversal, created_at)
       VALUES ('g1', '2026-12-08', 'nowhere', 500, 0, 'cash_payout', 'm1', 0, '2026-12-08T10:00:00Z')`,
    )
    expect((await pointsAtNothing(fx.db)).filter((d) => JSON.stringify(d).includes('an account'))).toHaveLength(1)
  })
})

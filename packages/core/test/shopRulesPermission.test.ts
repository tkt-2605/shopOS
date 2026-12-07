import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { setFeature, setStockPolicy, setRounding, setTaxScheme, loadFeatures } from '../src/services/features.js'
import { createUser } from '../src/services/auth.js'
import { PermissionError } from '../src/integrity/permissions.js'
import { freshDb, type Fixture } from './helpers.js'

/**
 * The shop's rules -- its feature switches, stock policy, rounding and tax
 * scheme -- are changed by someone with Settings' write, and the service says
 * so itself rather than trusting the Settings screen to be the only door.
 */

let fx: Fixture
beforeEach(async () => { fx = await freshDb() })
afterEach(async () => { await fx.db.close() })

async function cashier(): Promise<string> {
  const made = await createUser(fx.db, {
    username: 'cashier', password: 'counter-9', roleId: fx.seed.roleIds['Cashier']!, actorId: fx.adminId,
  })
  if (!made.ok) throw new Error(made.code)
  return made.userId
}

describe('changing the shop’s rules', () => {
  it('is refused to a cashier, for each of the four, and changes nothing', async () => {
    const ctx = { actorId: await cashier() }
    await expect(setFeature(fx.db, ctx, 'batchExpiry', true)).rejects.toThrow(PermissionError)
    await expect(setStockPolicy(fx.db, ctx, 'block')).rejects.toThrow(PermissionError)
    await expect(setRounding(fx.db, ctx, 'none')).rejects.toThrow(PermissionError)
    await expect(setTaxScheme(fx.db, ctx, 'composition')).rejects.toThrow(PermissionError)
    expect((await loadFeatures(fx.db)).batchExpiry).toBe(false)
  })

  it('is allowed to the admin', async () => {
    await setFeature(fx.db, { actorId: fx.adminId }, 'batchExpiry', true)
    expect((await loadFeatures(fx.db)).batchExpiry).toBe(true)
  })
})

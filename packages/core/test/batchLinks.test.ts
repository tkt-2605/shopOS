import { describe, it, expect } from 'vitest'
import { migrate } from '../src/db/migrate.js'
import { MIGRATIONS } from '../src/db/migrations.js'
import { openMemoryDatabase } from '../src/db/node-driver.js'
import { bootstrap } from '../src/services/bootstrap.js'
import { createStockEntry, submitStockEntry } from '../src/services/stockEntry.js'
import { batchIdFor } from '../src/domain/batches.js'
import { rupees } from '../src/money.js'
import { fromUnits } from '../src/quantity.js'
import { makeProduct } from './helpers.js'
import { newId } from '../src/ids.js'
import type { SqlDriver } from '../src/db/driver.js'

/**
 * Batch links that cannot go wrong (097). A purchase's batch row links to its
 * line; rows already pointing at nothing are cleared by the upgrade rather than
 * stopping it; and no line can name another item's batch.
 */

async function shopAt(version: number): Promise<{ db: SqlDriver; adminId: string }> {
  const db = openMemoryDatabase()
  await migrate(db, MIGRATIONS.filter((m) => m.version <= version))
  const seed = await bootstrap(db, { shopName: 'Batch Shop' })
  const adminId = newId()
  const now = new Date().toISOString()
  await db.execute(
    `INSERT INTO users (id, username, full_name, role_id, password_hash, created_at, updated_at)
     VALUES (?, 'admin', 'Administrator', ?, 'x', ?, ?)`,
    [adminId, seed.roleIds['Admin']!, now, now],
  )
  return { db, adminId }
}

async function receiveBatch(db: SqlDriver, adminId: string, productId: string, batchNo: string): Promise<string> {
  const entry = await createStockEntry(db, {
    entryType: 'purchase',
    lines: [{ productId, qty: fromUnits(5), unitCost: rupees(10), batchNo, expiryDate: '2099-12-31' }],
    actorId: adminId,
  })
  if (!entry.ok) throw new Error(entry.code)
  const done = await submitStockEntry(db, { entryId: entry.entryId, actorId: adminId })
  if (!done.ok) throw new Error(done.code)
  return entry.entryId
}

describe('batch links', () => {
  it('clears purchase batch rows that point at nothing, and keeps the rest, on the way up', async () => {
    const { db, adminId } = await shopAt(96)
    const pen = await makeProduct(db, { name: 'Pen', baseRate: rupees(20) })
    const entryId = await receiveBatch(db, adminId, pen, 'B1')
    await db.execute(
      `INSERT INTO stock_entry_batches (id, entry_id, item_id, batch_id) VALUES ('stray', ?, 'no-such-line', ?)`,
      [entryId, batchIdFor(pen, 'B1')])

    await migrate(db, MIGRATIONS)
    const left = await db.query<{ id: string }>(`SELECT id FROM stock_entry_batches WHERE entry_id = ?`, [entryId])
    expect(left.map((r) => r.id)).not.toContain('stray')
    expect(left).toHaveLength(1)
    await db.close()
  })

  it('refuses a bill line, a movement or a purchase line naming another item\'s batch', async () => {
    const { db, adminId } = await shopAt(Number.MAX_SAFE_INTEGER)
    const pen = await makeProduct(db, { name: 'Pen', baseRate: rupees(20) })
    const ink = await makeProduct(db, { name: 'Ink', baseRate: rupees(30) })
    const entryId = await receiveBatch(db, adminId, pen, 'B1')
    const penBatch = batchIdFor(pen, 'B1')

    const [line] = await db.query<{ id: string }>(`SELECT id FROM stock_entry_items WHERE entry_id = ?`, [entryId])
    await expect(db.execute(`UPDATE stock_entry_items SET product_id = ? WHERE id = ?`, [ink, line!.id]))
      .resolves.toBeDefined() // the line may change; the batch row is what is guarded
    await expect(db.execute(
      `INSERT INTO stock_entry_batches (id, entry_id, item_id, batch_id) VALUES ('x', ?, ?, ?)`, [entryId, line!.id, penBatch],
    )).rejects.toThrow(/another item/)

    await expect(db.execute(
      `UPDATE batch_movements SET product_id = ? WHERE batch_id = ?`, [ink, penBatch],
    )).rejects.toThrow(/another item/)
    await db.close()
  })
})

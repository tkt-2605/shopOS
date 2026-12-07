import { eq } from 'drizzle-orm'
import type { SqlDriver } from '../db/driver.js'
import { q, schema } from '../db/q.js'
import { writeAudit, type AuditContext } from '../integrity/audit.js'
import { requirePermission } from '../integrity/permissions.js'
import { isUqc } from '../domain/gstr1.js'

/**
 * The official unit code an item is counted in on the GST return (092), or
 * null to go back to the guess from its unit's name (`uqcFor`).
 */
export async function setItemUqc(
  db: SqlDriver,
  ctx: AuditContext & { actorId: string },
  productId: string,
  uqc: string | null,
): Promise<{ ok: true } | { ok: false; code: 'NOT_FOUND' | 'NOT_A_UQC' }> {
  await requirePermission(db, ctx.actorId, 'product', 'write')
  const code = uqc === null ? null : uqc.trim().toUpperCase()
  if (code !== null && !isUqc(code)) return { ok: false, code: 'NOT_A_UQC' }
  const [before] = await q(db).select({ uqc: schema.products.uqc }).from(schema.products).where(eq(schema.products.id, productId))
  if (!before) return { ok: false, code: 'NOT_FOUND' }
  if (before.uqc === code) return { ok: true }

  const now = (ctx.now ?? (() => new Date().toISOString()))()
  await db.transaction(async (tx) => {
    await q(tx).update(schema.products).set({ uqc: code, updatedAt: now }).where(eq(schema.products.id, productId))
    await writeAudit(tx, ctx, { entity: 'products', entityId: productId, action: 'update', before: { uqc: before.uqc }, after: { uqc: code } })
  })
  return { ok: true }
}

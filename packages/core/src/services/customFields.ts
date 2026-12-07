import { and, asc, eq } from 'drizzle-orm'
import type { SqlDriver } from '../db/driver.js'
import { q, schema } from '../db/q.js'
import { newId } from '../ids.js'
import { writeAudit, type AuditContext } from '../integrity/audit.js'
import { requirePermission } from '../integrity/permissions.js'
import { isFieldEntity, isFieldKind, type FieldDef, type FieldEntity, type FieldKind } from '../domain/customFields.js'

/**
 * Defining the shop's own fields (091). The values are written by each
 * record's own save, through `mergeExtra` (`domain/customFields.ts`).
 *
 * A field is switched off rather than deleted: its values stay on the records
 * that have them, and switching it on again brings them back.
 */

export type FieldResult =
  | { ok: true; fieldId: string }
  | { ok: false; code: 'NO_NAME' | 'BAD_ENTITY' | 'BAD_KIND' | 'NO_CHOICES' | 'NOT_FOUND' }

export async function listCustomFields(db: SqlDriver, entity: FieldEntity, opts: { includeOff?: boolean } = {}): Promise<FieldDef[]> {
  const rows = await q(db).select().from(schema.customFields)
    .where(opts.includeOff ? eq(schema.customFields.entity, entity)
      : and(eq(schema.customFields.entity, entity), eq(schema.customFields.isActive, 1)))
    .orderBy(asc(schema.customFields.sort), asc(schema.customFields.name))
  return rows.map((r) => ({
    id: r.id, entity, name: r.name, kind: r.kind as FieldKind, choices: r.choices ? JSON.parse(r.choices) as string[] : [],
  }))
}

export async function addCustomField(
  db: SqlDriver,
  ctx: AuditContext & { actorId: string },
  input: { entity: string; name: string; kind: string; choices?: readonly string[] },
): Promise<FieldResult> {
  await requirePermission(db, ctx.actorId, 'settings', 'write')
  const name = input.name.trim()
  if (name === '') return { ok: false, code: 'NO_NAME' }
  if (!isFieldEntity(input.entity)) return { ok: false, code: 'BAD_ENTITY' }
  if (!isFieldKind(input.kind)) return { ok: false, code: 'BAD_KIND' }
  const choices = [...new Set((input.choices ?? []).map((c) => c.trim()).filter(Boolean))]
  if (input.kind === 'choice' && choices.length === 0) return { ok: false, code: 'NO_CHOICES' }

  const id = newId()
  const now = (ctx.now ?? (() => new Date().toISOString()))()
  await db.transaction(async (tx) => {
    await q(tx).insert(schema.customFields).values({
      id, entity: input.entity, name, kind: input.kind,
      choices: input.kind === 'choice' ? JSON.stringify(choices) : null, createdAt: now, updatedAt: now,
    })
    await writeAudit(tx, ctx, { entity: 'custom_fields', entityId: id, action: 'create', after: { entity: input.entity, name, kind: input.kind } })
  })
  return { ok: true, fieldId: id }
}

export async function setCustomFieldOn(
  db: SqlDriver,
  ctx: AuditContext & { actorId: string },
  fieldId: string,
  on: boolean,
): Promise<FieldResult> {
  await requirePermission(db, ctx.actorId, 'settings', 'write')
  const [before] = await q(db).select({ isActive: schema.customFields.isActive }).from(schema.customFields)
    .where(eq(schema.customFields.id, fieldId))
  if (!before) return { ok: false, code: 'NOT_FOUND' }
  const now = (ctx.now ?? (() => new Date().toISOString()))()
  await db.transaction(async (tx) => {
    await q(tx).update(schema.customFields).set({ isActive: on ? 1 : 0, updatedAt: now }).where(eq(schema.customFields.id, fieldId))
    await writeAudit(tx, ctx, {
      entity: 'custom_fields', entityId: fieldId, action: 'update',
      before: { is_active: before.isActive }, after: { is_active: on ? 1 : 0 },
    })
  })
  return { ok: true, fieldId }
}

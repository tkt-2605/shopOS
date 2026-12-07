import { asc, eq } from 'drizzle-orm'
import type { SqlDriver } from '../db/driver.js'
import { q, schema } from '../db/q.js'
import { newId } from '../ids.js'
import { writeAudit, type AuditContext } from '../integrity/audit.js'
import { requirePermission } from '../integrity/permissions.js'
import type { AccountKind } from '../domain/ledger.js'

/**
 * The accounts the books post to (089), and the shop's own: a bank account, an
 * expense head, other income, a fixed asset.
 *
 * The 23 built in are the keys the books have always used, and each is
 * depended on by some posting, so none can be switched off; a shop's own can.
 * Names are not required to be unique: two tills offline can each add "Rent",
 * and refusing the second when they meet would lose a posting's label rather
 * than save one (schema review f7). The list shows both and a person merges.
 */

const KINDS: readonly AccountKind[] = ['asset', 'liability', 'equity', 'income', 'expense']

export interface AccountRow {
  id: string
  name: string
  kind: AccountKind
  builtIn: boolean
  isActive: boolean
}

export type AccountResult =
  | { ok: true; accountId: string }
  | { ok: false; code: 'NO_NAME' | 'BAD_KIND' | 'NOT_FOUND' | 'BUILT_IN' }

export async function listAccounts(db: SqlDriver): Promise<AccountRow[]> {
  const rows = await q(db).select().from(schema.accounts).orderBy(asc(schema.accounts.kind), asc(schema.accounts.name))
  return rows.map((r) => ({
    id: r.id, name: r.name, kind: r.kind as AccountKind, builtIn: r.builtIn === 1, isActive: r.isActive === 1,
  }))
}

export async function addAccount(
  db: SqlDriver,
  ctx: AuditContext & { actorId: string },
  input: { name: string; kind: AccountKind },
): Promise<AccountResult> {
  await requirePermission(db, ctx.actorId, 'settings', 'write')
  const name = input.name.trim()
  if (name === '') return { ok: false, code: 'NO_NAME' }
  if (!KINDS.includes(input.kind)) return { ok: false, code: 'BAD_KIND' }

  const id = newId()
  const now = (ctx.now ?? (() => new Date().toISOString()))()
  await db.transaction(async (tx) => {
    await q(tx).insert(schema.accounts).values({ id, name, kind: input.kind, createdAt: now, updatedAt: now })
    await writeAudit(tx, ctx, { entity: 'accounts', entityId: id, action: 'create', after: { name, kind: input.kind } })
  })
  return { ok: true, accountId: id }
}

/** A built-in account can be renamed -- "UPI and bank transfers" may be "HDFC current" -- but not switched off. */
export async function saveAccount(
  db: SqlDriver,
  ctx: AuditContext & { actorId: string },
  input: { accountId: string; name?: string; isActive?: boolean },
): Promise<AccountResult> {
  await requirePermission(db, ctx.actorId, 'settings', 'write')
  const [before] = await q(db).select().from(schema.accounts).where(eq(schema.accounts.id, input.accountId))
  if (!before) return { ok: false, code: 'NOT_FOUND' }
  const name = input.name === undefined ? before.name : input.name.trim()
  if (name === '') return { ok: false, code: 'NO_NAME' }
  const isActive = input.isActive === undefined ? before.isActive : input.isActive ? 1 : 0
  if (before.builtIn === 1 && isActive === 0) return { ok: false, code: 'BUILT_IN' }

  const now = (ctx.now ?? (() => new Date().toISOString()))()
  await db.transaction(async (tx) => {
    await q(tx).update(schema.accounts).set({ name, isActive, updatedAt: now }).where(eq(schema.accounts.id, input.accountId))
    await writeAudit(tx, ctx, {
      entity: 'accounts', entityId: input.accountId, action: 'update',
      before: { name: before.name, is_active: before.isActive }, after: { name, is_active: isActive },
    })
  })
  return { ok: true, accountId: input.accountId }
}

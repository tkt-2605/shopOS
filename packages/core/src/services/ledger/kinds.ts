import type { SqlDriver } from '../../db/driver.js'
import type { GlLine } from '../../domain/ledger.js'
import type { Voucher } from './post.js'

/**
 * Every kind of document that posts to the books, in one registry.
 *
 * A kind is three things: how it posts (`build`), how a document of it that
 * should be in the books and is not is found (`missing`), and -- when
 * cancelling it moves stock -- which stock voucher its reversal is written
 * under. They used to be a `switch` in `vouchers.ts` and a table of queries in
 * `ledger.ts`, two places a new document type had to be added to by hand and
 * could be added to one of and not the other (roadmap Phase 2, "slots in the
 * ledger").
 *
 * The seven kinds that exist register at the foot of `vouchers.ts`. A new one
 * registers beside its own code; the database's own list of kinds the books
 * know (087's `gl_entries_voucher_type_is_known`) still needs its migration,
 * and `pointsAtNothing.ts` needs to know where its id points -- the guard test
 * there holds it to this registry.
 */

export interface Built {
  voucher: Voucher
  lines: GlLine[]
}

export interface VoucherKind {
  type: string
  /** The entries a document of this kind posts, or null when it posts none. */
  build: (tx: SqlDriver, id: string) => Promise<Built | null>
  /**
   * A select of documents of this kind that should have entries and have
   * none, as `type, id, docstatus, at`. raw: each joins the ledger by its own key.
   */
  missing: string
  /** The stock-ledger voucher its reversing movements are written under, if it moves stock. */
  reversalStock?: string
}

const kinds = new Map<string, VoucherKind>()

export function voucherKind(kind: VoucherKind): void {
  kinds.set(kind.type, kind)
}

export function voucherKinds(): readonly VoucherKind[] {
  return [...kinds.values()]
}

export function kindOf(type: string): VoucherKind | null {
  return kinds.get(type) ?? null
}

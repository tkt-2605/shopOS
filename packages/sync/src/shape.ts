/**
 * What replicates, and in what shape.
 *
 * This list exists three times in the schema already — once in 021's feed
 * triggers, once in 022's revision triggers, and once in whatever applies an
 * incoming change. Three copies of one list is three chances to add a table to
 * two of them, and the failure that causes is the quiet kind: a row that is fed
 * but never applied, or applied without its lines.
 *
 * So it is written here once, and `replicaShape.test.ts` checks it against the
 * triggers actually in the database. A table added to the schema without being
 * decided about fails the test run rather than going missing in a shop.
 *
 * ── Two kinds of thing ──────────────────────────────────────────────────────
 *
 * **Records** replicate as themselves and are what the merge rule compares.
 *
 * **Lines** do not replicate on their own at all. A bill travels as a bill, with
 * its items, its payments and its fulfilments, because half a bill is not a
 * smaller bill — it is a wrong one. That is also why applying a record replaces
 * its lines outright rather than merging them one by one: the winning side's
 * document is the document, and a line-by-line merge of two versions of one bill
 * produces a bill neither till ever had.
 */

/**
 * A row as it travels: column name to value.
 *
 * The same shape as the driver's `Row`, spelled out here rather than imported,
 * because the domain describes records and never touches the database that
 * holds them. The two are structurally one type, so either is accepted where
 * the other is asked for.
 */
type Row = Record<string, string | number | bigint | Uint8Array | null>

export interface RecordShape {
  table: string
  /** The column the row is identified by. `settings` is keyed by its name. */
  key: string
  /** Tables holding this record's lines, and the column pointing back here. */
  lines: ReadonlyArray<{ table: string; parentKey: string }>
  /**
   * When only some of this table's rows travel, the condition the ones that do
   * satisfy — as SQL, because the two places that need it are a trigger and an
   * `INSERT … SELECT`.
   *
   * Absent for every table but two -- bills (042) and returns (057) -- and that is the point of it being here
   * rather than a name checked against in a loop somewhere: the rule is a
   * replication decision, and this file is where replication decisions are
   * written down once instead of three times.
   */
  travels?: string
  /**
   * Columns that say when a machine wrote the row rather than what the row
   * says. Two copies that differ only in these are one row, and arriving is
   * not an edit. Only the two ledgers whose ids two tills can derive alike:
   * `gl_entries`, and `stock_ledger`, whose correction of a double reversal
   * (`stockReversals.ts`, `<id>~dup`) every till that finds one writes itself.
   */
  incidental?: readonly string[]
}

/** One record as it crosses between two tills. */
export interface ChangeRecord {
  table: string
  rowId: string
  op: 'upsert' | 'delete'
  /** Null for a delete, and for a row that vanished before it could be read. */
  row: Row | null
  /** Its lines, by table. Absent for a record that has none. */
  lines?: Record<string, Row[]>
}

/** A batch of records, and how far through the sender's feed it reaches. */
export interface ChangeBatch {
  /** The sending machine, so the receiver can attribute and tiebreak. */
  fromDevice: string | null
  /** The sender's schema version. A mismatch refuses before any row moves. */
  schemaVersion: number
  records: ChangeRecord[]
  /** The feed seq of the last record here. The receiver's next cursor. */
  upTo: number
  /** False when there is more waiting behind this batch. */
  complete: boolean
}

/*
 * Which tables travel is the app's to say, once, at load: ShopOS lists its
 * own in `domain/replicaShape.ts` and registers them there. The library only
 * ever reads the list, so nothing in it names a table of any one app.
 */
let registered: readonly RecordShape[] | null = null
let byTable = new Map<string, RecordShape>()

/** The app's tables that travel, in dependency order. Called once, at load. */
export function setReplicated(shapes: readonly RecordShape[]): void {
  registered = shapes
  byTable = new Map(shapes.map((s) => [s.table, s]))
}

/** The registered list. Throws, naming the fix, if the app never registered. */
export function replicated(): readonly RecordShape[] {
  if (registered === null) throw new Error('@shopos/sync: no tables registered -- call setReplicated() at startup')
  return registered
}

export function shapeOf(table: string): RecordShape | undefined {
  return byTable.get(table)
}

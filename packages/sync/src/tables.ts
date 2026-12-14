/**
 * The library's own tables: the change feed, the merge state, the peers, and
 * the two lists a person reviews (quarantine and conflicts). Typed here so the
 * library queries them without the app's schema; ShopOS's db/schema.ts
 * re-exports them, so its parity test still holds them to the real database.
 */
import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core'

export const changeFeed = sqliteTable('change_feed', {
  seq: integer().primaryKey({ autoIncrement: true }),
  tableName: text('table_name').notNull(),
  rowId: text('row_id').notNull(),
  op: text().notNull(),
  at: text().notNull(),
  /** The till this row arrived from, or null when it was written here. */
  originDevice: text('origin_device'),
  /**
   * For a delete, the `rev` the row was at when it went. Null everywhere else,
   * and null for a delete this till cannot account for. See migration 040.
   */
  deletedRev: integer('deleted_rev'),
}, (table) => [
  index('idx_change_feed_origin').on(table.originDevice, table.seq),
])

export const syncState = sqliteTable('sync_state', {
  id: integer().primaryKey(),
  applying: integer().default(0).notNull(),
  /** How far this till's own feed has been pruned. Migration 061. */
  prunedThrough: integer('pruned_through').default(0).notNull(),
  /** Whether the books have been filled in for this database's history. Migration 066. */
  ledgerFilled: integer('ledger_filled').default(0).notNull(),
  /** The till this one syncs through, or null in a shop that has none. Migration 071. */
  mainDevice: text('main_device'),
  /** Raised at every change of main; the highest heard wins. Migration 071. */
  mainEpoch: integer('main_epoch').default(0).notNull(),
  /** When this till handed the main on (`handTheMainTo`); it answers until the new main has caught up. Migration 077. */
  handedOverAt: text('handed_over_at'),
})

export const syncPeers = sqliteTable('sync_peers', {
  deviceId: text('device_id').primaryKey().notNull(),
  label: text(),
  theirCursor: integer('their_cursor').default(0).notNull(),
  myCursor: integer('my_cursor').default(0).notNull(),
  lastAgreedAt: text('last_agreed_at'),
  createdAt: text('created_at').notNull(),
  secret: text(),
  address: text(),
  lastError: text('last_error'),
  lastTriedAt: text('last_tried_at'),
  /**
   * The shape of this peer: `lan` asks and answers, `cloud` answers and never
   * asks, `none` asks and cannot answer. Migration 044 carries the argument —
   * it used to be inferred from `address IS NOT NULL`, which gets a phone right
   * by accident and a cloud peer wrong.
   */
  reach: text().default('lan').notNull(),
  /** The last feed position this peer reported. `their_head - their_cursor` is
   *  how far behind that till this one is. */
  theirHead: integer('their_head').default(0).notNull(),
  /**
   * When that head was reported. Null means never — which is the one thing a
   * `NOT NULL DEFAULT 0` column could not say, because 0 is also what a peer
   * whose feed has been pruned empty honestly reports. See migration 048.
   */
  headSaidAt: text('head_said_at'),
  /** How far this peer's clock is from ours, as of the last handshake. Zero
   *  means level, or a peer too old to say. See migration 046. */
  clockSkewMs: integer('clock_skew_ms').default(0).notNull(),
  /**
   * The peer's certificate fingerprint, exchanged at pairing. Null everywhere
   * today, because nothing serves TLS yet — see migration 047 for why the
   * column exists before the thing that fills it.
   */
  fingerprint: text(),
})

export const syncQuarantine = sqliteTable('sync_quarantine', {
  id: text().primaryKey().notNull(),
  at: text().notNull(),
  peerDevice: text('peer_device'),
  tableName: text('table_name').notNull(),
  rowId: text('row_id').notNull(),
  op: text().notNull(),
  reason: text().notNull(),
  record: text().notNull(),
  acknowledged: integer().default(0).notNull(),
}, (table) => [
  index('idx_sync_quarantine_at').on(table.acknowledged, table.at),
])

export const syncConflicts = sqliteTable('sync_conflicts', {
  id: text().primaryKey().notNull(),
  at: text().notNull(),
  peerDevice: text('peer_device'),
  tableName: text('table_name').notNull(),
  rowId: text('row_id').notNull(),
  winner: text().notNull(),
  explain: text().notNull(),
  acknowledged: integer().default(0).notNull(),
}, (table) => [
  index('idx_sync_conflicts_at').on(table.acknowledged, table.at),
])


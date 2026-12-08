import type Database from 'better-sqlite3'
import { KEYS_OFF } from '../src/db/migrate.js'

/**
 * One migration file applied straight to a better-sqlite3 handle, the way the
 * replay tests walk a database up one version at a time -- including the
 * keys-off way a rebuild of a parent table runs (`db/migrate.ts`).
 */
export function applyRaw(db: Database.Database, sql: string, version: number): void {
  const rebuild = sql.trimStart().startsWith(KEYS_OFF)
  if (rebuild) db.pragma('foreign_keys = OFF')
  try {
    db.exec('BEGIN')
    if (rebuild) db.pragma('legacy_alter_table = ON')
    db.exec(sql)
    if (rebuild) {
      const broken = db.pragma('foreign_key_check') as unknown[]
      if (broken.length > 0) throw new Error(`migration ${version} left ${broken.length} dangling link(s)`)
      db.pragma('legacy_alter_table = OFF')
    }
    db.exec(`PRAGMA user_version = ${version}`)
    db.exec('COMMIT')
  } catch (err) {
    if (db.inTransaction) db.exec('ROLLBACK')
    throw err
  } finally {
    if (rebuild) db.pragma('foreign_keys = ON')
  }
}

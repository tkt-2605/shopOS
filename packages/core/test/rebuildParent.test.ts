import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { migrate, KEYS_OFF, RebuildBrokeLinksError, type Migration } from '../src/db/migrate.js'
import { openMemoryDatabase } from '../src/db/node-driver.js'
import type { SqlDriver } from '../src/db/driver.js'

/**
 * Rebuilding a table other tables point at, without losing them.
 *
 * Dropping a parent with foreign keys on deletes its rows first, and every
 * ON DELETE CASCADE child with them: rebuilding `bills` the ordinary way
 * would empty `bill_payments`. A migration that starts with KEYS_OFF is run
 * with the keys off, checked before it commits, and the keys come back on.
 */

const base: Migration = {
  version: 1,
  name: '001_base.sql',
  sql: `
CREATE TABLE parent (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('a')));
CREATE TABLE child (id TEXT PRIMARY KEY, parent_id TEXT NOT NULL REFERENCES parent(id) ON DELETE CASCADE);
CREATE TABLE note (id TEXT PRIMARY KEY, child_id TEXT NOT NULL);
CREATE TRIGGER child_touches_parent AFTER INSERT ON child BEGIN
  UPDATE parent SET kind = kind WHERE id = NEW.parent_id;
END;
INSERT INTO parent VALUES ('p1', 'a');
INSERT INTO child VALUES ('c1', 'p1');
`,
}

const rebuild = (sql: string): Migration => ({ version: 2, name: '002_rebuild.sql', sql })

const widen = `${KEYS_OFF}
CREATE TABLE parent_new (id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('a', 'b')));
INSERT INTO parent_new SELECT id, kind FROM parent;
DROP TABLE parent;
ALTER TABLE parent_new RENAME TO parent;
`

let db: SqlDriver
beforeEach(() => { db = openMemoryDatabase() })
afterEach(async () => { await db.close() })

const keysOn = async () => (await db.get<{ foreign_keys: number }>('PRAGMA foreign_keys'))?.foreign_keys

describe('a migration that rebuilds a parent table', () => {
  it('loses the children the ordinary way -- which is why the other way exists', async () => {
    await migrate(db, [base, rebuild(widen.replace(KEYS_OFF, '-- plain'))]).catch(() => undefined)
    const left = await db.get<{ n: number }>('SELECT count(*) AS n FROM child')
    // Either it failed on the trigger or it cascaded; it did not keep the child safely.
    const version = (await db.get<{ user_version: number }>('PRAGMA user_version'))?.user_version
    expect(version === 1 || left?.n === 0).toBe(true)
  })

  it('keeps every child, the other tables\' triggers, and the keys on afterwards', async () => {
    expect(await migrate(db, [base, rebuild(widen)])).toBe(2)
    expect((await db.get<{ n: number }>('SELECT count(*) AS n FROM child'))?.n).toBe(1)
    expect(await keysOn()).toBe(1)

    // The new CHECK holds, the link still binds, and the child's trigger still finds its parent.
    await db.execute(`INSERT INTO parent VALUES ('p2', 'b')`)
    await db.execute(`INSERT INTO child VALUES ('c2', 'p2')`)
    await expect(db.execute(`INSERT INTO child VALUES ('c3', 'nobody')`)).rejects.toThrow()
  })

  it('keeps nothing when it would leave a row pointing at nothing, and puts the keys back', async () => {
    const dropsP1 = `${KEYS_OFF}
CREATE TABLE parent_new (id TEXT PRIMARY KEY, kind TEXT NOT NULL);
DROP TABLE parent;
ALTER TABLE parent_new RENAME TO parent;
`
    await expect(migrate(db, [base, rebuild(dropsP1)])).rejects.toBeInstanceOf(RebuildBrokeLinksError)
    expect((await db.get<{ user_version: number }>('PRAGMA user_version'))?.user_version).toBe(1)
    expect((await db.get<{ n: number }>('SELECT count(*) AS n FROM parent'))?.n).toBe(1)
    expect(await keysOn()).toBe(1)
  })
})

import type { SqlDriver } from '../db/driver.js'
import { clock } from '../clock.js'
import { findDiscrepancies } from './discrepancies.js'
import { listPeers } from './sync/peers.js'

/**
 * "Ready to update?" -- whether this till's database is in a state an update
 * can safely start from, said before anyone presses Install.
 *
 * An update migrates the database. A migration run on a file that is already
 * damaged, on books that do not balance, or while changes sit unsent to the
 * main, turns a small problem into a hard one: the copy kept before the update
 * holds the damage too, and the unsent changes cross a version boundary. So
 * each of those stops; the rest only warns (`update-rollout.md`; roadmap
 * Phase 1). The app adds what only it can see -- whether a backup was taken
 * recently -- and the health report carries the answer to the vendor's console.
 *
 * Read-only. It changes nothing and takes a moment on a large shop.
 */

export type Level = 'ok' | 'warn' | 'stop'

export interface ReadinessItem {
  /** Stable, for a test or a console: `database`, `books`, `sync`, … */
  key: string
  level: Level
  /** One line a shopkeeper can read. */
  says: string
}

export interface Readiness {
  /** True when nothing stops. Warnings do not. */
  ready: boolean
  items: ReadinessItem[]
  at: string
}

const DAY_MS = 24 * 60 * 60 * 1000

export async function readyToUpdate(db: SqlDriver): Promise<Readiness> {
  const items: ReadinessItem[] = []

  /* ── the file itself ─────────────────────────────────────────────── */
  const check = await db.query<Record<string, unknown>>('PRAGMA quick_check')
  const sound = check.length === 1 && Object.values(check[0]!)[0] === 'ok'
  const broken = await db.query<Record<string, unknown>>('PRAGMA foreign_key_check')
  items.push(sound && broken.length === 0
    ? { key: 'database', level: 'ok', says: 'The database is sound.' }
    : { key: 'database', level: 'stop', says: sound
        ? `${broken.length} record(s) point at something that is not there. Send the shop’s data to support before updating.`
        : 'The database failed its check. Do not update; send the shop’s data to support.' })

  /* ── the books ───────────────────────────────────────────────────── */
  // raw: one sum over the whole ledger.
  const gl = await db.get<{ d: number; c: number }>('SELECT COALESCE(SUM(debit), 0) AS d, COALESCE(SUM(credit), 0) AS c FROM gl_entries')
  items.push(gl && gl.d === gl.c
    ? { key: 'books', level: 'ok', says: 'The books balance.' }
    : { key: 'books', level: 'stop', says: 'The books do not balance. Send the shop’s data to support before updating.' })

  /* ── the other tills ─────────────────────────────────────────────── */
  const peers = await listPeers(db)
  const owed = peers.filter((p) => p.waiting > 0 || (p.behind ?? 0) > 0)
  // raw: counts of what is waiting for a person.
  const setAside = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_quarantine WHERE acknowledged = 0'))?.n ?? 0
  const now = clock.now()
  const quiet = peers.filter((p) => p.lastAgreedAt === null || now - Date.parse(p.lastAgreedAt) > DAY_MS)
  if (peers.length === 0) {
    items.push({ key: 'sync', level: 'ok', says: 'No other tills to catch up with.' })
  } else if (owed.length > 0) {
    items.push({ key: 'sync', level: 'stop', says: `Not caught up with ${owed.map((p) => p.label ?? p.deviceId.slice(0, 8)).join(', ')}. `
      + 'Let the tills sync first, so nothing unsent crosses the update.' })
  } else if (quiet.length > 0) {
    items.push({ key: 'sync', level: 'warn', says: `Has not agreed with ${quiet.map((p) => p.label ?? p.deviceId.slice(0, 8)).join(', ')} in the last day. `
      + 'Switch it on and let it sync first if you can.' })
  } else {
    items.push({ key: 'sync', level: 'ok', says: 'Every till is caught up.' })
  }
  if (setAside > 0) {
    items.push({ key: 'set_aside', level: 'stop', says: `${setAside} record(s) from another till were set aside. Look at them on the Sync screen first.` })
  }

  /* ── what the Problems page says ─────────────────────────────────── */
  const problems = await findDiscrepancies(db)
  items.push(problems.length === 0
    ? { key: 'problems', level: 'ok', says: 'Nothing on the Problems page.' }
    : { key: 'problems', level: 'warn', says: `${problems.length} thing(s) on the Problems page. An update does not fix them; look at them when you can.` })

  return { ready: items.every((i) => i.level !== 'stop'), items, at: new Date(now).toISOString() }
}

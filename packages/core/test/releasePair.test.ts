import { describe, it, expect, afterEach, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

/**
 * An older release's till and this build's till, in one shop, syncing.
 *
 * Every other sync test runs this build on every till, so none of them can see
 * the one thing a migration's "additive" label claims: that a till still on the
 * last release and a till already updated can go on trading with each other.
 * A shop's tills update a day apart, the main first (`update-rollout.md`), and
 * this is that day.
 *
 * Run by `node tools/release-pair.mjs [tag]`, which unpacks the release's
 * packages/core and points RELEASE_PAIR_ROOT at it. Skipped in an ordinary
 * `npm test`, where there is no second build to load.
 *
 * The shop is made and paired on the old release, as a real shop was. Then one
 * till is updated -- its database file reopened by this build and migrated,
 * as the installer does -- and both trade, apart and together, over real HTTP:
 * each till answers through its own build's `handleSyncRequest`. Then the other
 * is updated. What must hold:
 *
 *   - while they differ, if the old release is at or above this build's floor
 *     (MIN_PEER_SCHEMA_VERSION), every sync between them succeeds; if it is
 *     below, every sync is refused with SCHEMA_MISMATCH and both go on billing;
 *   - once both are updated they converge: the same rows in every compared
 *     table, balanced books on each, and nothing on the Problems page.
 */

const OLD_ROOT = process.env.RELEASE_PAIR_ROOT
/** The keys the shop's licence was signed with; set once both builds are loaded. */
let shopKeys: unknown = []
const TAG = process.env.RELEASE_PAIR_TAG ?? 'the older release'
const NEW_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const SEEDS = Number(process.env.RELEASE_PAIR_SEEDS ?? 4)

vi.setConfig({ testTimeout: 180_000 })

/* ── one build: its own module graph, loaded from its own folder ───────── */

// The two builds are two module graphs whose types can differ; this test only
// calls functions whose names and arguments both releases share.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

interface Build {
  label: string
  schema: number
  floor: number
  helpers: Any; licence: Any; server: Any; client: Any; auth: Any; sync: Any; device: Any
  driver: Any; migrate: Any; migrations: Any; billing: Any; payments: Any; cash: Any
  registers: Any; stock: Any; discrepancies: Any; licensing: Any
}

async function load(root: string, label: string): Promise<Build> {
  const m = (p: string): Promise<Any> => import(pathToFileURL(join(root, p)).href)
  const [helpers, licence, server, client, auth, sync, device, driver, migrate, migrations,
    schemaVersion, kinds, billing, payments, cash, registers, stock, discrepancies, licensing] = await Promise.all([
    m('test/helpers.ts'), m('test/licenceHelper.ts'), m('src/services/syncServer.ts'),
    m('src/services/syncClient.ts'), m('src/services/syncAuth.ts'), m('src/services/sync.ts'),
    m('src/device.ts'), m('src/db/node-driver.ts'), m('src/db/migrate.ts'), m('src/db/migrations.ts'),
    m('src/db/schemaVersion.ts'), m('src/db/migrationKinds.ts'), m('src/services/billing.ts'),
    m('src/services/payments.ts'), m('src/services/cash.ts'), m('src/services/registers.ts'),
    m('src/services/stockEntry.ts'), m('src/services/discrepancies.ts'), m('src/services/licence.ts'),
  ])
  return {
    label, schema: schemaVersion.EXPECTED_SCHEMA_VERSION, floor: kinds.MIN_PEER_SCHEMA_VERSION,
    helpers, licence, server, client, auth, sync, device, driver, migrate, migrations,
    billing, payments, cash, registers, stock, discrepancies, licensing,
  }
}

/* ── a till: a database file, the build it runs, and a port ────────────── */

interface Till {
  name: 'A' | 'B'
  id: string
  build: Build
  db: Any
  file: string
  register: string
  server: Server
  url: string
}

const TILL_A = '1111aaaa-1111-4111-8111-111111111111'
const TILL_B = '2222bbbb-2222-4222-8222-222222222222'
const NOW = new Date('2026-06-10T10:00:00')
const P = (rupees: number) => rupees * 100
const Q = (units: number) => units * 10_000

async function as<T>(t: Till, fn: () => Promise<T>): Promise<T> {
  const before = t.build.device.deviceId()
  t.build.device.setDeviceId(t.id)
  try { return await fn() } finally { t.build.device.setDeviceId(before) }
}

/** Answers as whichever build the till runs now, so an update needs no restart of the port. */
function listen(t: Omit<Till, 'server' | 'url'>): Promise<{ server: Server; url: string }> {
  const till = t as Till
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += String(chunk) })
    req.on('end', () => {
      void (async () => {
        try {
          const answer: Any = await as(till, () => till.build.server.handleSyncRequest(till.db, {
            path: req.url ?? '/', body,
            auth: (req.headers['x-shopos-auth'] as string | undefined) ?? null,
          }, undefined, { keys: shopKeys }))
          res.writeHead(answer.status, { 'content-type': 'application/json' })
          res.end(answer.body)
        } catch (err) {
          res.writeHead(500, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ code: 'SERVER_ERROR', message: String(err) }))
        }
      })()
    })
  })
  return new Promise((done) => server.listen(0, '127.0.0.1', () => {
    done({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })
  }))
}

/** From memory to a file, so the till can later be closed and reopened by another build. */
async function toFile(build: Build, db: Any, file: string): Promise<Any> {
  await db.execute(`VACUUM INTO '${file.replace(/'/g, "''")}'`)
  await db.close()
  return build.driver.openDatabase(file)
}

/** What the installer does: the same file, opened by the new build and migrated. */
async function update(t: Till, to: Build): Promise<void> {
  await t.db.close()
  t.db = to.driver.openDatabase(t.file)
  await to.migrate.migrate(t.db, to.migrations.MIGRATIONS)
  t.build = to
}

interface Shop { a: Till; b: Till; admin: string; pen: string; khata: string; dir: string }
const open: Shop[] = []
afterEach(async () => {
  for (const s of open.splice(0)) {
    for (const t of [s.a, s.b]) {
      await new Promise<void>((r) => t.server.close(() => r()))
      try { await t.db.close() } catch { /* already closed */ }
    }
    try { rmSync(s.dir, { recursive: true, force: true }) } catch { /* Windows may hold a file */ }
  }
})

/** A shop made on the old release: the main (A), and B joined to it by its pairing code. */
async function shopOn(old: Build): Promise<Shop> {
  const dir = mkdtempSync(join(tmpdir(), 'release-pair-'))
  old.server.withdrawPairing()
  old.auth.forgetNonces()

  const fx = await old.helpers.freshDb()
  await old.licence.licenseTill(fx.db)
  const aDb = await toFile(old, fx.db, join(dir, 'a.db'))
  const bDb = await toFile(old, await old.helpers.emptyDb(), join(dir, 'b.db'))
  const a0 = { name: 'A' as const, id: TILL_A, build: old, db: aDb, file: join(dir, 'a.db'), register: fx.seed.registerId }
  const b0 = { name: 'B' as const, id: TILL_B, build: old, db: bDb, file: join(dir, 'b.db'), register: '' }
  const a: Till = { ...a0, ...(await listen(a0)) }
  const b: Till = { ...b0, ...(await listen(b0)) }
  // Same objects the servers answer for.
  Object.assign(a0, a); Object.assign(b0, b)
  const A = a0 as Till, B = b0 as Till

  const code = old.server.offerPairing()
  await as(B, () => old.client.pairWith(B.db, A.url, code, 'Back counter'))

  let pen = '', khata = ''
  await as(A, async () => {
    await A.db.execute(`UPDATE registers SET claimed_by = ? WHERE id = ?`, [TILL_A, A.register])
    const r = await old.registers.createRegister(A.db, { name: 'Back counter', prefix: 'BC', actorId: fx.adminId })
    if (!r.ok) throw new Error(`register: ${r.code}`)
    B.register = r.registerId
    await A.db.execute(`UPDATE registers SET claimed_by = ? WHERE id = ?`, [TILL_B, r.registerId])
    pen = await old.helpers.makeProduct(A.db, { name: 'Pen', baseRate: P(100), taxRateBp: 0 })
    const e = await old.stock.createStockEntry(A.db, {
      entryType: 'purchase', lines: [{ productId: pen, qty: Q(500), unitCost: P(50) }],
      supplierName: 'Acme', actorId: fx.adminId, now: NOW, postingDate: '2026-06-10',
    })
    if (!e.ok) throw new Error(`stock: ${e.code}`)
    const s = await old.stock.submitStockEntry(A.db, { entryId: e.entryId, actorId: fx.adminId, now: NOW })
    if (!s.ok) throw new Error(`stock submit: ${s.code}`)
    khata = await old.helpers.makeCustomer(A.db, 'Khata')
  })
  const shop: Shop = { a: A, b: B, admin: fx.adminId, pen, khata, dir }
  open.push(shop)
  expect((await sync(shop)).ok, 'B could not take the shop from A on the old release').toBe(true)
  for (const t of [A, B]) {
    await as(t, () => t.build.cash.getOrOpenSession(t.db, { registerId: t.register, userId: fx.adminId, now: NOW }))
  }
  await sync(shop)
  return shop
}

/** B asks A, with B's own build, as a counter does every few seconds. */
async function sync(s: Shop): Promise<{ ok: boolean; code?: string }> {
  const b = s.b
  const [peer]: Any[] = await as(b, () => b.build.client.pairedPeers(b.db))
  if (!peer) throw new Error('B has no peer to dial')
  return as(b, () => b.build.sync.syncWith(b.db, b.build.client.httpTransport(peer), b.register))
}

/* ── trade ─────────────────────────────────────────────────────────────── */

async function sell(s: Shop, t: Till, units: number, customerId: string | null): Promise<string> {
  return as(t, async () => {
    const draft = await t.build.billing.createBill(t.db, {
      registerId: t.register, ...(customerId ? { customerId } : {}),
      lines: [{ productId: s.pen, qty: Q(units) }], actorId: s.admin, now: NOW,
    })
    if (!draft.ok) throw new Error(`${t.name} on ${t.build.label} could not draft a bill: ${draft.code}`)
    const done = await t.build.billing.submitBill(t.db, {
      billId: draft.billId, payments: [{ method: customerId ? 'credit' : 'cash', amount: draft.grandTotal }],
      actorId: s.admin, now: NOW,
    })
    if (!done.ok) throw new Error(`${t.name} on ${t.build.label} could not bill: ${done.code}`)
    return draft.billId
  })
}

async function pay(s: Shop, t: Till, amount: number): Promise<void> {
  const r: Any = await as(t, () => t.build.payments.recordPayment(t.db, {
    customerId: s.khata, amount, method: 'cash', registerId: t.register, actorId: s.admin, now: NOW,
  }))
  if (!r.ok) throw new Error(`${t.name} on ${t.build.label} could not take a payment: ${r.code}`)
}

/**
 * Cancels one of this till's own submitted bills, if it has one. A refusal is
 * a business rule answering (a credit bill a payment was set against cannot be
 * cancelled), not a fault: it is returned, and only a throw fails the test.
 */
async function cancelOwn(s: Shop, t: Till, pick: number): Promise<string> {
  const mine = await t.db.query(
    `SELECT id FROM bills WHERE docstatus = 1 AND register_id = ? ORDER BY doc_no`, [t.register]) as { id: string }[]
  if (mine.length === 0) return 'nothing to cancel'
  const bill = mine[pick % mine.length]!
  const r: Any = await as(t, () => t.build.billing.cancelBill(t.db, { billId: bill.id, reason: 'wrong item', actorId: s.admin, now: NOW }))
  return r.ok ? 'cancelled' : `refused ${r.code}`
}

function rng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { next, int: (n: number) => Math.floor(next() * n) }
}

/** Some trade on both tills, with syncs between; returns what each sync answered. */
async function trade(s: Shop, seed: number, steps: number): Promise<{ log: string[]; syncs: { ok: boolean; code?: string }[] }> {
  const r = rng(seed)
  const log: string[] = []
  const syncs: { ok: boolean; code?: string }[] = []
  for (let i = 0; i < steps; i++) {
    const t = r.next() < 0.5 ? s.a : s.b
    const roll = r.int(10)
    if (roll < 4) { const n = 1 + r.int(4); const c = r.next() < 0.4 ? s.khata : null; await sell(s, t, n, c); log.push(`${t.name} sells ${n}${c ? ' on credit' : ''}`) }
    else if (roll < 6) { const amt = P([50, 100, 200][r.int(3)]!); await pay(s, t, amt); log.push(`${t.name} takes ${amt / 100}`) }
    else if (roll < 7) { log.push(`${t.name} cancels one of its own: ${await cancelOwn(s, t, r.int(50))}`) }
    else { const res = await sync(s); syncs.push(res); log.push(`sync: ${res.ok ? 'ok' : res.code}`) }
  }
  syncs.push(await sync(s))
  return { log, syncs }
}

/* ── what must hold afterwards ─────────────────────────────────────────── */

const COMPARED = ['bills', 'bill_items', 'bill_payments', 'payment_entries', 'payment_allocations',
  'gl_entries', 'stock_ledger', 'products', 'customers', 'registers', 'cash_movements'] as const

async function fingerprint(t: Till): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {}
  for (const table of COMPARED) {
    const rows = await t.db.query(`SELECT * FROM ${table}`) as Record<string, unknown>[]
    // raw: the whole row, every column, so any column the two builds disagree on shows
    out[table] = rows.map((row) => JSON.stringify(Object.keys(row).sort().map((k) => [k, row[k]]))).sort()
  }
  return out
}

async function converge(s: Shop): Promise<void> {
  for (let i = 0; i < 6; i++) {
    const res = await sync(s)
    expect(res.ok, `after both updated, sync was refused: ${JSON.stringify(res)}`).toBe(true)
  }
}

/**
 * Faults an older release has on its own, which a till still on it can leave
 * behind whatever this build does. Excused only when the older release is from
 * before the fix, and printed every time, never hidden.
 */
const KNOWN_IN_OLDER: { kind: string; table: string; fixedIn: string; why: string }[] = [
  { kind: 'sync_dropped', table: 'cash_sessions', fixedIn: '0.8.5',
    why: 'a main before 0.8.5 sent a counter its own drawer back as its own edit after merging it (sync/record.ts, relay)' },
]

const older = (tag: string, than: string) => {
  const v = (x: string) => x.replace(/^v/, '').split('.').map(Number)
  const [a, b] = [v(tag), v(than)]
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0)
  return false
}

async function healthy(s: Shop, NEW: Build): Promise<string[]> {
  const wrong: string[] = []
  const [fa, fb] = [await fingerprint(s.a), await fingerprint(s.b)]
  for (const table of COMPARED) {
    if (JSON.stringify(fa[table]) !== JSON.stringify(fb[table])) {
      const theirs = new Set(fb[table]); const mine = new Set(fa[table])
      wrong.push(`${table} differs: only on A ${JSON.stringify(fa[table]!.filter((x) => !theirs.has(x)).slice(0, 2))}, only on B ${JSON.stringify(fb[table]!.filter((x) => !mine.has(x)).slice(0, 2))}`)
    }
  }
  for (const t of [s.a, s.b]) {
    const [gl] = await t.db.query('SELECT COALESCE(SUM(debit),0) d, COALESCE(SUM(credit),0) c FROM gl_entries') as { d: number; c: number }[]
    if (gl!.d !== gl!.c) wrong.push(`${t.name}: books off by ${gl!.d - gl!.c}`)
    const problems = await NEW.discrepancies.findDiscrepancies(t.db) as { kind: string; title?: string }[]
    let excused = false
    if (problems.length > 0 && problems.every((p) => p.kind === 'sync_dropped')) {
      const tables = (await t.db.query('SELECT DISTINCT table_name AS t FROM sync_conflicts') as { t: string }[]).map((r) => r.t)
      const known = tables.map((table) => KNOWN_IN_OLDER.find((k) => k.kind === 'sync_dropped' && k.table === table && older(TAG, k.fixedIn)))
      if (known.length > 0 && known.every(Boolean)) {
        excused = true
        for (const k of known) console.log(`excused on ${t.name} (${TAG} is older than ${k!.fixedIn}): ${k!.why}`)
      }
    }
    if (!excused) for (const p of problems) wrong.push(`${t.name}: on the Problems page: ${p.kind} ${p.title ?? ''}`)
    if (!excused && problems.some((p) => p.kind === 'sync_dropped')) {
      const dropped = await t.db.query('SELECT table_name, row_id, winner, explain FROM sync_conflicts') as Record<string, string>[]
      for (const d of dropped) {
        const session = d['table_name'] === 'cash_sessions'
          ? await t.db.get('SELECT s.register_id, s.docstatus, s.closed_at, (SELECT count(*) FROM cash_movements m WHERE m.session_id = s.id) AS moves, s.rev FROM cash_sessions s WHERE s.id = ?', [d['row_id']]) as Record<string, unknown>
          : null
        const whose = session ? (session['register_id'] === s.a.register ? "A's drawer" : session['register_id'] === s.b.register ? "B's drawer" : 'another drawer') : ''
        wrong.push(`  ${t.name} dropped: ${d['table_name']} ${String(d['row_id']).slice(0, 8)} ${whose} ${session ? JSON.stringify(session) : ''} kept ${d['winner']}: ${d['explain']}`)
      }
    }
  }
  return wrong
}

/* ── the pair ──────────────────────────────────────────────────────────── */

describe.skipIf(!OLD_ROOT)(`a till on ${TAG} and a till on this build, in one shop`, () => {
  let OLD: Build, NEW: Build
  const builds = async () => {
    OLD ??= await load(OLD_ROOT!, TAG)
    NEW ??= await load(NEW_ROOT, 'this build')
    /* The shop's licence is signed on the old release with its test key. Both
       builds trust that key, as a real shop's tills both trust the shipped one:
       without it a counter reads the licence as forged and goes view-only. */
    shopKeys = OLD.licence.TEST_KEYS
    OLD.licensing.useLicenceKeys(shopKeys)
    NEW.licensing.useLicenceKeys(shopKeys)
    return { OLD, NEW }
  }

  for (const first of ['A', 'B'] as const) {
    const who = first === 'A' ? 'the main updates first, as the rollout says' : 'a counter updates before the main'
    it(`${who}: they trade through the day between, and agree once both are updated`, async () => {
      const { OLD, NEW } = await builds()
      /* Whether the two can talk while they differ, from both sides' floors:
         each refuses a peer below its own floor. */
      const compatible = OLD.schema >= NEW.floor && NEW.schema >= OLD.floor
      const failures: string[] = []
      const seen: Record<string, number> = {}

      for (let k = 0; k < SEEDS; k++) {
        const seed = 4242 + k * 7919
        const s = await shopOn(OLD)
        await trade(s, seed, 6)

        await update(first === 'A' ? s.a : s.b, NEW)
        const between = await trade(s, seed + 1, 14)
        for (const res of between.syncs) {
          const said = res.ok ? 'ok' : String(res.code)
          seen[said] = (seen[said] ?? 0) + 1
          if (compatible && !res.ok) failures.push(`seed ${seed}: ${OLD.label} (schema ${OLD.schema}) and this build (schema ${NEW.schema}) are meant to sync, and a sync was refused: ${JSON.stringify(res)}\n  ${between.log.join('; ')}`)
          if (!compatible && (res.ok || res.code !== 'SCHEMA_MISMATCH')) failures.push(`seed ${seed}: across the floor a sync must be refused with SCHEMA_MISMATCH, got ${JSON.stringify(res)}`)
        }

        await update(first === 'A' ? s.b : s.a, NEW)
        await trade(s, seed + 2, 6)
        await converge(s)
        for (const w of await healthy(s, NEW)) failures.push(`seed ${seed}: ${w}\n  ${between.log.join('; ')}`)

        for (const t of [s.a, s.b]) await new Promise<void>((r) => t.server.close(() => r()))
        open.splice(open.indexOf(s), 1)
        for (const t of [s.a, s.b]) await t.db.close()
        try { rmSync(s.dir, { recursive: true, force: true }) } catch { /* Windows may hold a file */ }
      }
      console.log(`${TAG} (schema ${OLD.schema}, floor ${OLD.floor}) with this build (schema ${NEW.schema}, floor ${NEW.floor}), `
        + `${first === 'A' ? 'main' : 'counter'} first: ${compatible ? 'meant to sync' : 'meant to refuse'} while they differ; `
        + `syncs between them over ${SEEDS} seeds: ${JSON.stringify(seen)}`)
      expect(failures, failures.join('\n')).toEqual([])
    })
  }
})

import { describe, it, expect, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { freshDb, makeProduct } from '../../../packages/core/test/helpers.js'
import { createBill, submitBill } from '../../../packages/core/src/services/billing.js'
import { createStockEntry, submitStockEntry } from '../../../packages/core/src/services/stockEntry.js'
import { rupees } from '../../../packages/core/src/money.js'
import { fromUnits } from '../../../packages/core/src/quantity.js'
import { loadShop } from '../src/load.js'
import { preflight, renderPreflight, changedFigures, figures, type Figures } from '../src/preflight.js'

/**
 * The preflight: this build's update on a copy of a shop, GREEN when the shop's
 * figures come through it unchanged and its database and books are sound.
 */

let dirs: string[] = []
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
})

/** A shop with stock and a paid bill, on this build's schema, written to a file. */
async function aShop(): Promise<string> {
  const fx = await freshDb()
  const productId = await makeProduct(fx.db, { baseRate: rupees(100), taxRateBp: 0 })
  const entry = await createStockEntry(fx.db, {
    entryType: 'purchase', lines: [{ productId, qty: fromUnits(20), unitCost: rupees(50) }], actorId: fx.adminId,
  })
  if (!entry.ok) throw new Error(entry.code)
  const received = await submitStockEntry(fx.db, { entryId: entry.entryId, actorId: fx.adminId })
  if (!received.ok) throw new Error(received.code)
  const draft = await createBill(fx.db, { registerId: fx.seed.registerId, lines: [{ productId, qty: fromUnits(2) }], actorId: fx.adminId })
  if (!draft.ok) throw new Error(draft.code)
  const paid = await submitBill(fx.db, { billId: draft.billId, payments: [{ method: 'cash', amount: draft.grandTotal }], actorId: fx.adminId })
  if (!paid.ok) throw new Error(paid.code)
  const dir = mkdtempSync(join(tmpdir(), 'shopos-preflight-'))
  dirs.push(dir)
  const file = join(dir, 'shop.db')
  await fx.db.execute(`VACUUM INTO '${file.replace(/'/g, "''")}'`)
  await fx.db.close()
  return file
}

const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

describe('preflight', () => {
  it('is GREEN for a sound shop, and never writes to the file it was given', async () => {
    const file = await aShop()
    const before = sha(file)
    const shop = await loadShop(file, { bringUp: false })
    try {
      const p = await preflight(shop)
      expect(p.green, p.reasons.join('\n')).toBe(true)
      expect(p.after.billsIssued).toBe(1)
      expect(renderPreflight(p)).toMatch(/^GREEN: /)
    } finally {
      await shop.close()
    }
    expect(sha(file)).toBe(before)
  })

  it('is RED, and says what moved, when an update changes what the shop billed', async () => {
    const file = await aShop()
    const shop = await loadShop(file, { bringUp: false })
    try {
      /* An update that duplicated a bill: what a bad migration looks like from
         outside. (Editing one is refused by the database's own guard.) */
      const bad = { ...shop, bringUp: async () => {
        await shop.bringUp()
        const cols = (await shop.db.query<{ name: string }>(`SELECT name FROM pragma_table_info('bills')`)).map((c) => `"${c.name}"`)
        const copy = cols.map((c) => c === '"id"' ? `id || '-twin'` : c === '"doc_no"' ? `doc_no || '-twin'` : c === '"idempotency_key"' ? 'NULL' : c)
        await shop.db.execute(`INSERT INTO bills (${cols.join(', ')}) SELECT ${copy.join(', ')} FROM bills LIMIT 1`)
      } }
      const p = await preflight(bad)
      expect(p.green).toBe(false)
      expect(p.reasons).toContain('the update changed issued bills: 1 before, 2 after')
      expect(p.reasons).toContain('the update changed total billed (paise): 20000 before, 40000 after')
      expect(renderPreflight(p)).toMatch(/^RED: do not send this shop the release yet/)
    } finally {
      await shop.close()
    }
  })

  it('is RED when the books do not balance after the update', async () => {
    const file = await aShop()
    const shop = await loadShop(file, { bringUp: false })
    try {
      const bad = { ...shop, bringUp: async () => {
        await shop.bringUp()
        await shop.db.execute(`INSERT INTO gl_entries (id, posting_date, account, debit, credit, voucher_type, voucher_id, is_reversal, created_at)
          SELECT 'one-sided', posting_date, 'cash', 100, 0, voucher_type, voucher_id, 0, created_at FROM gl_entries LIMIT 1`)
      } }
      const p = await preflight(bad)
      expect(p.green).toBe(false)
      expect(p.reasons.some((r) => r.startsWith('Books:') || r.startsWith('the update changed ledger debits'))).toBe(true)
    } finally {
      await shop.close()
    }
  })
})

describe('the figures', () => {
  const base: Figures = {
    billsIssued: 3, billsCancelled: 0, billedTotal: 300, ledgerLines: 9, ledgerDebit: 900, ledgerCredit: 900,
    stockQty: 10, paymentsTaken: 1, paymentsTotal: 100, items: 2, customers: 1, owed: { 'cust-0001-aaaa': 200 },
  }

  it('names a customer whose balance moved', () => {
    expect(changedFigures(base, { ...base, owed: { 'cust-0001-aaaa': 150 } }))
      .toEqual(['what 1 customer(s) owe changed, e.g. cust-000: 200 before, 150 after'])
  })

  it('does not compare what the old schema had nowhere to keep', () => {
    const old: Figures = { ...base, ledgerLines: null, ledgerDebit: null, ledgerCredit: null, owed: null }
    expect(changedFigures(old, { ...base, ledgerLines: 120, owed: { x: 5 } })).toEqual([])
  })
})

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'fixtures', 'real-shop.db')
describe.skipIf(!existsSync(FIXTURE))('the fixture shop, from schema 26', () => {
  it('comes through this build’s update GREEN, with its history put in the books', async () => {
    const shop = await loadShop(FIXTURE, { bringUp: false })
    try {
      const before = await figures(shop.db)
      expect(before.ledgerLines).toBeNull()
      const p = await preflight(shop)
      expect(p.green, p.reasons.join('\n')).toBe(true)
      expect(p.schemaFrom).toBe(26)
      expect(p.after.ledgerLines).toBeGreaterThan(0)
    } finally {
      await shop.close()
    }
  })
})

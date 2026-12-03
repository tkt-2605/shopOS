import { describe, it, expect, afterEach } from 'vitest'
import { rupees } from '../src/money.js'
import { fromUnits } from '../src/quantity.js'
import { createBill, submitBill, cancelBill } from '../src/services/billing.js'
import { recordPayment } from '../src/services/payments.js'
import { createStockEntry, submitStockEntry } from '../src/services/stockEntry.js'
import { getOrOpenSession } from '../src/services/cash.js'
import { findDiscrepancies } from '../src/services/discrepancies.js'
import { LOOSE_LINKS } from '../src/services/discrepancies/pointsAtNothing.js'
import { freshDb, makeProduct, makeCustomer, type Fixture } from './helpers.js'

/**
 * Rows that name a document this till does not have, on the Problems page.
 *
 * A ledger entry, a stock movement or a drawer movement names its document by
 * kind and id, with no foreign key behind it. A day of ordinary trade must
 * raise nothing here; a row left pointing at a missing document must be named,
 * once per kind of row and kind of document however many rows there are.
 */

const NOW = new Date('2026-06-10T10:00:00')
let fx: Fixture
afterEach(async () => { await fx.db.close() })

async function aDayOfTrade(): Promise<{ pen: string; khata: string; session: string }> {
  const pen = await makeProduct(fx.db, { name: 'Pen', baseRate: rupees(100), taxRateBp: 1800 })
  const e = await createStockEntry(fx.db, {
    entryType: 'purchase', lines: [{ productId: pen, qty: fromUnits(50), unitCost: rupees(50) }],
    supplierName: 'Acme', actorId: fx.adminId, now: NOW, postingDate: '2026-06-10',
  })
  if (!e.ok) throw new Error(e.code)
  const s = await submitStockEntry(fx.db, { entryId: e.entryId, actorId: fx.adminId, now: NOW })
  if (!s.ok) throw new Error(s.code)
  const session = await getOrOpenSession(fx.db, { registerId: fx.seed.registerId, userId: fx.adminId, now: NOW })
  const khata = await makeCustomer(fx.db, 'Khata')
  const bills: string[] = []
  for (const [units, customer] of [[2, null], [3, khata], [1, null]] as const) {
    const d = await createBill(fx.db, {
      registerId: fx.seed.registerId, ...(customer ? { customerId: customer } : {}),
      lines: [{ productId: pen, qty: fromUnits(units) }], actorId: fx.adminId, now: NOW,
    })
    if (!d.ok) throw new Error(d.code)
    const done = await submitBill(fx.db, {
      billId: d.billId, payments: [{ method: customer ? 'credit' : 'cash', amount: d.grandTotal }], actorId: fx.adminId, now: NOW,
    })
    if (!done.ok) throw new Error(done.code)
    bills.push(d.billId)
  }
  const paid = await recordPayment(fx.db, { customerId: khata, amount: rupees(100), method: 'cash', registerId: fx.seed.registerId, actorId: fx.adminId, now: NOW })
  if (!paid.ok) throw new Error(paid.code)
  const c = await cancelBill(fx.db, { billId: bills[2]!, reason: 'wrong item', actorId: fx.adminId, now: NOW })
  if (!c.ok) throw new Error(c.code)
  return { pen, khata, session: (session as { id?: string; sessionId?: string }).id ?? (session as { sessionId: string }).sessionId }
}

const named = async () => (await findDiscrepancies(fx.db)).filter((d) => d.kind === 'points_at_nothing')

describe('rows that point at nothing', () => {
  it('finds nothing after a day of ordinary trade: purchases, cash and credit bills, a payment, a cancel', async () => {
    fx = await freshDb()
    await aDayOfTrade()
    expect(await named()).toEqual([])
  })

  it('names rows whose document is missing, once per kind, and passes over a kind it does not know', async () => {
    fx = await freshDb()
    const { pen, session } = await aDayOfTrade()
    const at = NOW.toISOString()
    const gl = (id: string, account: string, debit: number, credit: number, type: string, voucher: string, party: [string, string] | null = null) =>
      fx.db.execute(
        `INSERT INTO gl_entries (id, posting_date, account, party_type, party_id, debit, credit, voucher_type, voucher_id, is_reversal, created_at)
         VALUES (?, '2026-06-10', ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        [id, account, party?.[0] ?? null, party?.[1] ?? null, debit, credit, type, voucher, at])

    // Two ledger lines of one lost bill: one finding, not two.
    await gl('ghost-1', 'cash', 5000, 0, 'bill', 'ghost-bill-0001')
    await gl('ghost-2', 'sales', 0, 5000, 'bill', 'ghost-bill-0001')
    // A ledger line for a customer who is not here.
    await gl('ghost-3', 'receivable', 700, 0, 'payment', (await fx.db.get<{ id: string }>('SELECT id FROM payment_entries LIMIT 1'))!.id, ['customer', 'ghost-customer'])
    await gl('ghost-4', 'cash', 0, 700, 'payment', (await fx.db.get<{ id: string }>('SELECT id FROM payment_entries LIMIT 1'))!.id)
    /* A kind written by a later build, arriving by sync: the ledger's own guard
       stands aside while a sync applies (087), so it can be here. Not known,
       so not reported. */
    await fx.db.execute('UPDATE sync_state SET applying = 1 WHERE id = 1')
    await gl('ghost-5', 'cash', 100, 0, 'gift_voucher', 'whatever')
    await gl('ghost-6', 'sales', 0, 100, 'gift_voucher', 'whatever')
    await fx.db.execute('UPDATE sync_state SET applying = 0 WHERE id = 1')
    // A stock reversal for that lost bill, and a drawer movement for a lost payment.
    await fx.db.execute(
      `INSERT INTO stock_ledger (id, product_id, posting_date, qty_change, unit_cost, balance_qty, voucher_type, voucher_id, created_at)
       VALUES ('ghost-sl', ?, '2026-06-10', 10000, 5000, 0, 'bill_reversal', 'ghost-bill-0001', ?)`, [pen, at])
    await fx.db.execute(
      `INSERT INTO cash_movements (id, session_id, direction, amount, method, source_type, source_id, created_at)
       VALUES ('ghost-cm', ?, 'in', 700, 'cash', 'customer_receipt', 'ghost-payment', ?)`, [session, at])

    const found = await named()
    const titles = found.map((d) => d.title).sort()
    expect(titles).toEqual([
      '1 drawer movements point at a payment that is not on this till',
      '1 entries in the books point at a customer that is not on this till',
      '1 stock movements point at a bill that is not on this till',
      '2 entries in the books point at a bill that is not on this till',
    ])
    const lostBill = found.find((d) => d.title.startsWith('2 entries'))!
    expect(lostBill.refs).toEqual(['ghost-bi'])
    expect(lostBill.amount).toBe(5000)
    expect(lostBill.area).toBe('records')
    expect(found.every((d) => d.action.includes('Catch up now'))).toBe(true)
  })

  it('knows where every kind of ledger voucher points', async () => {
    /* `ledger/vouchers.ts` names every voucher type a ledger line can carry. A
       new type there without a line here would be passed over as unknown,
       silently, which is the one way this check can go blind. */
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('../src/services/ledger/vouchers.ts', import.meta.url), 'utf8')
    const types = [...src.matchAll(/case '([a-z_]+)': return/g)].map((m) => m[1]!)
    expect(types.length).toBeGreaterThan(5)
    const glVouchers = LOOSE_LINKS.find((l) => l.from === 'gl_entries' && l.column === 'voucher_id')!
    expect(types.filter((t) => !(t in glVouchers.to))).toEqual([])
  })
})

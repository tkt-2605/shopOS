import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { createBill, submitBill, type SqlDriver, type TaxScheme } from '@shopos/core'
import { freshDb, makeProduct, type Fixture } from '../../../packages/core/test/helpers'
import { rupees } from '../../../packages/core/src/money'
import { fromUnits } from '../../../packages/core/src/quantity'
import { newId } from '../../../packages/core/src/ids'

/**
 * The ledger tab, opened on a person. A customer who paid at the counter has
 * no entries in the books, so the tab shows their statement instead, with the
 * bill on it. Walk-in is the bills that name nobody, which the books never
 * name either.
 */

const core: { db: SqlDriver | null; taxScheme: TaxScheme } = { db: null, taxScheme: 'regular' }
vi.mock('../src/core/CoreProvider', () => ({ useCore: () => core }))
vi.mock('../src/core/syncLoop', () => ({ onSyncRound: () => () => {} }))
vi.mock('../src/ui/Completeness', () => ({ Completeness: () => null }))
vi.mock('../src/core/exportFile', () => ({ saveFile: vi.fn() }))
vi.mock('../src/core/pdf', () => ({ reportPdf: vi.fn(), statementPdf: vi.fn() }))
vi.mock('../src/core/print', () => ({ printStatement: vi.fn() }))

const { default: Reports } = await import('../src/pages/Reports')

let fx: Fixture
let customer: string
let walkInNo: string
beforeEach(async () => {
  fx = await freshDb()
  core.db = fx.db
  customer = newId()
  const now = new Date().toISOString()
  await fx.db.execute(
    `INSERT INTO customers (id, name, created_at, updated_at) VALUES (?, 'Ravi Paid Cash', ?, ?)`, [customer, now, now])
  const pen = await makeProduct(fx.db, { name: 'Pen', baseRate: rupees(50), taxRateBp: 0 })
  const draft = await createBill(fx.db, { registerId: fx.seed.registerId, customerId: customer, lines: [{ productId: pen, qty: fromUnits(1) }], actorId: fx.adminId })
  if (!draft.ok) throw new Error(draft.code)
  const done = await submitBill(fx.db, { billId: draft.billId, payments: [{ method: 'cash', amount: draft.grandTotal }], actorId: fx.adminId })
  if (!done.ok) throw new Error(done.code)
  const anon = await createBill(fx.db, { registerId: fx.seed.registerId, lines: [{ productId: pen, qty: fromUnits(2) }], actorId: fx.adminId })
  if (!anon.ok) throw new Error(anon.code)
  const paid = await submitBill(fx.db, { billId: anon.billId, payments: [{ method: 'upi', amount: anon.grandTotal }], actorId: fx.adminId })
  if (!paid.ok) throw new Error(paid.code)
  walkInNo = paid.docNo
})
afterEach(async () => { cleanup(); await fx.db.close() })

async function openLedger() {
  render(<Reports />)
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Ledger' })).not.toBeNull())
  fireEvent.click(screen.getByRole('button', { name: 'Ledger' }))
  const pick = await screen.findByRole('combobox', { name: 'Whose' })
  await waitFor(() => expect(screen.queryByRole('option', { name: 'Ravi Paid Cash' })).not.toBeNull())
  return pick
}

describe('the ledger, opened on a person', () => {
  it('shows a customer who paid at the counter their statement, bill and all', async () => {
    const pick = await openLedger()
    expect(screen.getByRole('group', { name: 'Customers' })).toBeTruthy()
    fireEvent.change(pick, { target: { value: `customer:${customer}` } })
    expect(await screen.findByText(/Paid at the counter/)).toBeTruthy()
    expect(screen.queryByRole('combobox', { name: 'Book' })).toBeNull()
  })

  it('lists the bills that name no customer under Walk-in', async () => {
    const pick = await openLedger()
    // The seeded "Walk-in" record is not offered twice.
    expect(screen.queryByRole('option', { name: 'Walk-in' })).toBeNull()
    fireEvent.change(pick, { target: { value: 'walkin' } })
    expect(await screen.findByText(walkInNo)).toBeTruthy()
    expect(screen.getByText('UPI')).toBeTruthy()
    expect(screen.getByText(/^1 bill,/)).toBeTruthy()
  })
})

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { createBill, submitBill, type SqlDriver, type TaxScheme } from '@shopos/core'
import { freshDb, makeProduct, type Fixture } from '../../../packages/core/test/helpers'
import { rupees } from '../../../packages/core/src/money'
import { fromUnits } from '../../../packages/core/src/quantity'
import { newId } from '../../../packages/core/src/ids'

/**
 * The ledger tab, picked to one customer who paid at the counter. The books
 * name nobody on such a bill, so the khata is empty -- and the page says so,
 * and shows the bill on the full statement, rather than a blank table.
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
})
afterEach(async () => { cleanup(); await fx.db.close() })

describe('the ledger, narrowed to a customer who paid at the counter', () => {
  it('says why the khata is empty, and shows the bill on the full statement', async () => {
    render(<Reports />)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ledger' })).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'Ledger' }))
    const pick = await screen.findByRole('combobox', { name: 'Customer or supplier' })
    await waitFor(() => expect(screen.queryByRole('option', { name: 'Ravi Paid Cash · customer' })).not.toBeNull())
    expect(screen.getByRole('group', { name: 'No account entries (paid at the counter)' })).toBeTruthy()
    fireEvent.change(pick, { target: { value: `customer:${customer}` } })

    expect(await screen.findByText(/Ravi Paid Cash has no khata entries in this range, only 1 bill paid in full at the counter/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Full statement' }))
    expect(await screen.findByText(/Paid at the counter/)).toBeTruthy()
  })
})

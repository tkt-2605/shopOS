import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react'
import {
  migrate, bootstrap, newId, loadFeatures, createStockEntry, submitStockEntry, shelfPricesFor,
  type SqlDriver, type BootstrapResult,
} from '@shopos/core'
/* Reached around `@shopos/core` on purpose: see `invoiceFromBill.test.tsx`. */
import { openMemoryDatabase } from '../../../packages/core/src/db/node-driver'
import { MIGRATIONS } from '../../../packages/core/src/db/migrations'
import { loadPermissions } from '../../../packages/core/src/integrity/permissions'
import { fromUnits, toUnits } from '../../../packages/core/src/quantity'

/**
 * Prices on the shelf, on the item page's Stock tab and at Stock In (070).
 * Ball Pen (black), as on till 1 on 15 Dec: 138 at the item's ₹10 and 50
 * printed ₹12.
 */

let db: SqlDriver
let seed: BootstrapResult
let pen: string
let adminId: string
let core: Record<string, unknown>

vi.mock('../src/core/CoreProvider', () => ({
  useCore: () => core,
  useUser: () => core['user'],
  useDb: () => core['db'],
}))
vi.mock('../src/core/useShopChanged', () => ({ useShopChanged: () => {} }))
vi.mock('../src/core/attachments', () => ({
  storeFile: vi.fn(), readFile: vi.fn(), deleteFile: vi.fn(), filesFromTransfer: () => [], nameFor: () => '',
}))

const { ShelfPricesPanel } = await import('../src/pages/inventory/ShelfPricesPanel')
const { default: StockIn } = await import('../src/pages/StockIn')

beforeEach(async () => {
  db = openMemoryDatabase()
  await migrate(db, MIGRATIONS)
  seed = await bootstrap(db, { shopName: 'TRT Stationery' })
  adminId = newId()
  const now = new Date().toISOString()
  const roleId = seed.roleIds['Admin']!
  await db.execute(
    `INSERT INTO users (id, username, full_name, role_id, password_hash, created_at, updated_at)
     VALUES (?, 'admin', 'Administrator', ?, 'x', ?, ?)`,
    [adminId, roleId, now, now],
  )
  pen = newId()
  await db.execute(
    `INSERT INTO products (id, name, base_rate, mrp, tax_rate_bp, created_at, updated_at)
     VALUES (?, 'Ball Pen (black)', 1000, 1000, 0, ?, ?)`,
    [pen, now, now],
  )
  await received(138, null)
  await received(50, 1200)
  core = {
    db,
    features: await loadFeatures(db),
    taxScheme: 'regular',
    user: {
      id: adminId, username: 'admin', fullName: 'Administrator', roleId, roleName: 'Admin',
      permissions: await loadPermissions(db, roleId),
    },
  }
})

afterEach(async () => {
  cleanup()
  await db.close()
})

async function received(units: number, mrp: number | null) {
  const entry = await createStockEntry(db, {
    entryType: 'purchase',
    lines: [{ productId: pen, qty: fromUnits(units), unitCost: 500 as never, ...(mrp ? { mrp: mrp as never, saleRate: mrp as never } : {}) }],
    actorId: adminId,
  })
  if (!entry.ok) throw new Error(entry.code)
  await submitStockEntry(db, { entryId: entry.entryId, actorId: adminId })
}

const shelf = async () => (await shelfPricesFor(db, pen)).map((p) => [p.mrp, p.rate, toUnits(p.balance)])
const panel = () => render(
  <ShelfPricesPanel things={[{ id: pen, label: null, name: 'Ball Pen (black)', baseUnit: 'piece' }]}
    ask={async () => true} onChanged={() => {}} />,
)

describe('the Stock tab’s prices on the shelf', () => {
  it('lists each price with how many are at it', async () => {
    panel()
    await screen.findByText('138 piece')
    expect(screen.getByText('50 piece')).toBeTruthy()
    expect(screen.getByText('the item’s own price')).toBeTruthy()
  })

  it('changes the rate of the ₹12 packs', async () => {
    panel()
    const box = await screen.findByLabelText('Rate at MRP 1200') as HTMLInputElement
    fireEvent.change(box, { target: { value: '11' } })
    fireEvent.blur(box)
    await waitFor(async () => expect(await shelf()).toEqual([[1000, 1000, 138], [1200, 1100, 50]]))
    await screen.findByText(/now sells at ₹11\.00/)
  })

  it('refuses a rate above the MRP and keeps the old one', async () => {
    panel()
    const box = await screen.findByLabelText('Rate at MRP 1200') as HTMLInputElement
    fireEvent.change(box, { target: { value: '13' } })
    fireEvent.blur(box)
    await screen.findByText(/cannot sell above its MRP/)
    expect(await shelf()).toEqual([[1000, 1000, 138], [1200, 1200, 50]])
  })

  it('moves the ₹12 packs back to the item’s price, and the price is gone', async () => {
    panel()
    await screen.findByText('50 piece')
    fireEvent.click(screen.getAllByText('Move…')[1]!)
    fireEvent.click(await screen.findByText('Move'))
    await screen.findByText(/50 piece of Ball Pen \(black\) moved from MRP ₹12\.00/)
    expect(await shelf()).toEqual([[1000, 1000, 188]])
  })

  it('moves packs found at a new MRP, and says so when asked for more than there are', async () => {
    panel()
    await screen.findByText('138 piece')
    fireEvent.click(screen.getAllByText('Move…')[0]!)
    fireEvent.change(await screen.findByLabelText('How many'), { target: { value: '200' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'new' } })
    fireEvent.change(screen.getByLabelText('MRP'), { target: { value: '15' } })
    fireEvent.click(screen.getByText('Move'))
    await screen.findByText(/more than the 138 piece at this price/)
    fireEvent.change(screen.getByLabelText('How many'), { target: { value: '10' } })
    fireEvent.click(screen.getByText('Move'))
    await screen.findByText(/moved from MRP ₹10\.00 to MRP ₹15\.00/)
    expect(await shelf()).toEqual([[1000, 1000, 128], [1200, 1200, 50], [1500, 1000, 10]])
  })
})

describe('Stock In, goods going out', () => {
  it('asks which price a write-off came from, and takes it from there', async () => {
    render(<StockIn />)
    await act(() => new Promise((r) => setTimeout(r, 30)))
    fireEvent.change(document.getElementById('entry-type')!, { target: { value: 'wastage' } })
    const box = screen.getByPlaceholderText(/Scan or search an item/)
    fireEvent.change(box, { target: { value: 'Ball' } })
    await waitFor(() => expect(screen.getAllByText(/Ball Pen/).length).toBeGreaterThan(0))
    fireEvent.keyDown(box, { key: 'Enter' })
    const from = await screen.findByLabelText('From price') as HTMLSelectElement
    expect([...from.options].map((o) => o.text)).toEqual(['from MRP ₹10.00 · 138 left', 'from MRP ₹12.00 · 50 left'])
    fireEvent.change(from, { target: { value: 'MRP 12.00' } })
    fireEvent.change(document.querySelector<HTMLInputElement>('table input.qty-input')!, { target: { value: '2' } })
    fireEvent.click(screen.getByText('Post entry'))
    await waitFor(async () => expect(await shelf()).toEqual([[1000, 1000, 138], [1200, 1200, 48]]))
  })
})

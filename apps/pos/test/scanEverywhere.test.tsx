import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react'
import {
  migrate, bootstrap, newId, loadFeatures, setBarcodes,
  type SqlDriver, type BootstrapResult, type ProductListItem,
} from '@shopos/core'
/* Reached around `@shopos/core` on purpose: see `invoiceFromBill.test.tsx`. */
import { openMemoryDatabase } from '../../../packages/core/src/db/node-driver'
import { MIGRATIONS } from '../../../packages/core/src/db/migrations'
import { loadPermissions } from '../../../packages/core/src/integrity/permissions'

/**
 * A barcode scanner types the code and presses Enter. Every box that finds an
 * item takes one that way, by any of the item's codes (KS Supermarket, 15 Dec):
 * the stock count's jump box, a price list's Add an item, and an online
 * order's Add an item instead. Billing and Stock In have their own tests.
 */

let db: SqlDriver
let seed: BootstrapResult
let adminId: string
let core: Record<string, unknown>
let pen: string
let refill: string
let catalogItems: { id: string; name: string; brand: string | null; categoryId: null; units: { unit: string; price: number }[]; available: boolean; thumb: null; photo: null }[] = []

vi.mock('../src/core/CoreProvider', () => ({
  useCore: () => core,
  useUser: () => core['user'],
  useDb: () => core['db'],
}))
vi.mock('../src/core/useShopChanged', () => ({ useShopChanged: () => {} }))
vi.mock('@shopos/core/web', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  // The storefront's catalog wants categories listed online; what is tested here is the box.
  buildCatalog: async () => ({ items: catalogItems }),
}))

const { default: StockCount } = await import('../src/pages/StockCount')
const { AddItem } = await import('../src/pages/pricing/ListPrices')
const { SendBackChanged } = await import('../src/ui/OnlineOrderChanges')

async function item(name: string, codes: string[]): Promise<string> {
  const id = newId()
  const now = new Date().toISOString()
  await db.execute(
    `INSERT INTO products (id, name, base_rate, tax_rate_bp, created_at, updated_at) VALUES (?, ?, 1000, 0, ?, ?)`,
    [id, name, now, now],
  )
  const set = await setBarcodes(db, { actorId: adminId }, id, codes.map((barcode) => ({ barcode })))
  if (!set.ok) throw new Error(set.code)
  return id
}

beforeEach(async () => {
  db = openMemoryDatabase()
  await migrate(db, MIGRATIONS)
  seed = await bootstrap(db, { shopName: 'KS Supermarket' })
  adminId = newId()
  const now = new Date().toISOString()
  const roleId = seed.roleIds['Admin']!
  await db.execute(
    `INSERT INTO users (id, username, full_name, role_id, password_hash, created_at, updated_at)
     VALUES (?, 'admin', 'Administrator', ?, 'x', ?, ?)`,
    [adminId, roleId, now, now],
  )
  // The pen's printed code, and a second one on the case it comes in.
  pen = await item('Ball Pen', ['8901234500028', '8901234599990'])
  refill = await item('Pen Refill', ['8901234500042'])
  catalogItems = [pen, refill].map((id, i) => ({
    id, name: i === 0 ? 'Ball Pen' : 'Pen Refill', brand: null, categoryId: null,
    units: [{ unit: 'piece', price: 1000 }], available: true, thumb: null, photo: null,
  }))
  core = {
    db,
    registerName: 'Counter 1',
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

const scan = (box: HTMLElement, code: string) => {
  fireEvent.change(box, { target: { value: code } })
  fireEvent.keyDown(box, { key: 'Enter' })
}

describe('the stock count’s jump box', () => {
  it('goes to the line a scan means, by its second code, and back for the next scan', async () => {
    render(<StockCount />)
    fireEvent.click(await screen.findByText('Open a count sheet'))
    const box = await screen.findByPlaceholderText(/Jump to an item/) as HTMLInputElement
    scan(box, '8901234599990')
    const counted = () => document.querySelector<HTMLInputElement>(`input[data-count-line="${pen}"]`)!
    await waitFor(() => expect(document.activeElement).toBe(counted()))
    expect(box.value).toBe('')
    // Both lines are back on screen for the next scan.
    expect(document.querySelectorAll('input[data-count-line]')).toHaveLength(2)

    fireEvent.change(counted(), { target: { value: '12' } })
    fireEvent.keyDown(counted(), { key: 'Enter' })
    await waitFor(() => expect(document.activeElement).toBe(box))
  })

  it('shows a counted line again when it is scanned, even with only what is left showing', async () => {
    render(<StockCount />)
    fireEvent.click(await screen.findByText('Open a count sheet'))
    const box = await screen.findByPlaceholderText(/Jump to an item/) as HTMLInputElement
    scan(box, '8901234500042')
    const counted = () => document.querySelector<HTMLInputElement>(`input[data-count-line="${refill}"]`)
    await waitFor(() => expect(document.activeElement).toBe(counted()))
    fireEvent.change(counted()!, { target: { value: '3' } })
    fireEvent.keyDown(counted()!, { key: 'Enter' })
    fireEvent.click(screen.getByLabelText(/Only what is left/))
    await waitFor(() => expect(counted()).toBeNull())
    scan(box, '8901234500042')
    await waitFor(() => expect(document.activeElement).toBe(counted()))
  })
})

describe('a price list’s Add an item', () => {
  it('asks which item when the code is on two, instead of taking the first', async () => {
    const spare = await item('Ball Pen Spare', ['8901234500028'])
    const picked: ProductListItem[] = []
    render(<AddItem onPick={(p) => picked.push(p)} />)
    scan(screen.getByPlaceholderText(/Add an item to this list/), '8901234500028')
    await screen.findByText(/8901234500028 is on 2 items/)
    expect(picked).toEqual([])
    fireEvent.click(screen.getByText('Ball Pen Spare'))
    await waitFor(() => expect(picked.map((p) => p.id)).toEqual([spare]))
  })

  it('takes a code on one item straight away', async () => {
    const picked: ProductListItem[] = []
    render(<AddItem onPick={(p) => picked.push(p)} />)
    scan(screen.getByPlaceholderText(/Add an item to this list/), '8901234500042')
    await waitFor(() => expect(picked.map((p) => p.id)).toEqual([refill]))
  })
})

describe('an online order’s Add an item instead', () => {
  it('finds an item by a scan and puts it on the order', async () => {
    const order = {
      id: newId(), orderNo: 7, seenTotal: 1000, agreedAt: null,
      lines: [{ productId: refill, name: 'Pen Refill', unit: 'piece', qty: 1 }],
    }
    render(<SendBackChanged order={order as never} onCancel={() => {}} onSent={() => {}} onError={() => {}} />)
    await act(() => new Promise((r) => setTimeout(r, 30)))
    const box = screen.getByPlaceholderText(/Search by name or brand, or scan it/) as HTMLInputElement
    scan(box, '8901234599990')
    await waitFor(() => expect(screen.getByText('Ball Pen')).toBeTruthy())
    expect(box.value).toBe('')
  })
})

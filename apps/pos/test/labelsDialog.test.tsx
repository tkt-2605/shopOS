import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { Money, type ProductListItem } from '@shopos/core'
import { resetModalStack } from '../src/core/modalStack'

/**
 * Price labels from the Items page: how many of each item, which sheet, and
 * the page handed to the ordinary print path with the item's own barcode on it.
 */

const printed = vi.hoisted(() => ({ html: [] as string[] }))
vi.mock('../src/core/printHtml', () => ({
  printHtml: async (html: string) => { printed.html.push(html); return { ok: true } },
}))

const { LabelsDialog } = await import('../src/pages/inventory/LabelsDialog')

afterEach(() => { cleanup(); resetModalStack(); printed.html = []; localStorage.clear() })

const item = (id: string, name: string, barcode: string | null) =>
  ({ id, name, barcode, baseRate: Money.rupees(10), mrp: Money.rupees(12), isActive: true }) as ProductListItem

describe('the labels dialog', () => {
  it('prints one label of each ticked item by default, with the barcode drawn', async () => {
    const onClose = vi.fn()
    render(<LabelsDialog items={[item('a', 'Pen', '8901234567890'), item('b', 'Rubber band', null)]} onClose={onClose} />)
    expect(screen.getByText(/1 without a barcode/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Print 2 labels' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(printed.html).toHaveLength(1)
    expect((printed.html[0]!.match(/<svg class="bars"/g) ?? []).length).toBe(1)
    expect(printed.html[0]).toContain('8901234567890')
  })

  it('prints as many as asked, and remembers the sheet for next time', async () => {
    render(<LabelsDialog items={[item('a', 'Pen', '8901234567890')]} onClose={() => {}} />)
    fireEvent.change(screen.getByLabelText('How many labels for Pen'), { target: { value: '4' } })
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'roll-50x25' } })
    fireEvent.click(screen.getByRole('button', { name: 'Print 4 labels' }))
    await waitFor(() => expect(printed.html).toHaveLength(1))
    expect(printed.html[0]).toContain('size: 50mm 25mm')
    expect(localStorage.getItem('shopos.labels.layout')).toBe('roll-50x25')
  })
})

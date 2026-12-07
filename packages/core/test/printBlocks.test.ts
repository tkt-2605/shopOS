import { describe, it, expect, afterEach } from 'vitest'
import { buildInvoiceHtml } from '../src/domain/invoiceHtml.js'
import { buildReceipt } from '../src/domain/receipt/roll.js'
import { STANDARD_INVOICE, STANDARD_RECEIPT, withEveryBlock, blockLabel, blockNote, checkFormat } from '../src/domain/docFormat.js'
import { printBlock, forgetPrintBlock } from '../src/domain/printBlocks.js'
import { rupees, type Money } from '../src/money.js'
import { fromUnits } from '../src/quantity.js'
import type { ReceiptDoc } from '../src/domain/receipt.js'

/**
 * A feature's own block on the printed bill: registered once, it is in every
 * format (on or off as it says, where it says), named in the designer, and
 * printed on a sheet and on a roll -- with neither renderer edited.
 */

const doc: ReceiptDoc = {
  shop: { name: 'TRT Stationery', address: 'Perambalur', phone: null, gstin: null },
  docNo: 'B-1', postingDate: '2026-12-08', cashier: 'admin',
  items: [{ name: 'Pen', qty: fromUnits(1), saleUnit: 'pc', rate: rupees(10), lineTotal: rupees(10) }],
  subtotal: rupees(10), discount: 0 as Money, taxableTotal: rupees(10),
  cgst: 0 as Money, sgst: 0 as Money, igst: 0 as Money, grandTotal: rupees(10),
  payments: [{ method: 'cash', amount: rupees(10) }],
} as ReceiptDoc

afterEach(() => forgetPrintBlock('x.due'))

function registerDue(on = true) {
  printBlock({
    kind: 'x.due', label: 'Due date', note: 'When a credit bill is to be paid.', on, after: 'totals',
    sheet: () => '<p class="due">Pay by 15 Dec</p>',
    roll: (_doc, width) => 'Pay by 15 Dec'.padStart(width),
  })
}

describe('a feature’s own print block', () => {
  it('joins a format that never mentioned it, after the block it names', () => {
    registerDue()
    const kinds = withEveryBlock(STANDARD_RECEIPT).blocks.map((b) => b.kind)
    expect(kinds.indexOf('x.due')).toBe(kinds.indexOf('totals') + 1)
    expect(withEveryBlock(STANDARD_RECEIPT).blocks.find((b) => b.kind === 'x.due')?.on).toBe(true)
  })

  it('prints on a sheet and on a roll, with neither renderer knowing it', () => {
    registerDue()
    expect(buildInvoiceHtml(doc, withEveryBlock(STANDARD_INVOICE))).toContain('<p class="due">Pay by 15 Dec</p>')
    expect(buildReceipt(doc, withEveryBlock(STANDARD_RECEIPT))).toContain('Pay by 15 Dec')
  })

  it('is named in the designer, and passes the format check', () => {
    registerDue()
    expect(blockLabel('x.due')).toBe('Due date')
    expect(blockNote('x.due')).toBe('When a credit bill is to be paid.')
    expect(blockLabel('totals')).toBe('Totals')
    expect(checkFormat({ ...withEveryBlock(STANDARD_RECEIPT), name: 'Mine' })).toEqual([])
  })

  it('comes in switched off when it says so, and prints nothing then', () => {
    registerDue(false)
    const format = withEveryBlock(STANDARD_RECEIPT)
    expect(format.blocks.find((b) => b.kind === 'x.due')?.on).toBe(false)
    expect(buildReceipt(doc, format)).not.toContain('Pay by')
  })

  it('prints nothing, and does not fail, for a block whose feature this build lacks', () => {
    const format = { ...STANDARD_RECEIPT, blocks: [...STANDARD_RECEIPT.blocks, { kind: 'x.gone' as const, on: true }] }
    expect(() => buildReceipt(doc, format)).not.toThrow()
    expect(blockLabel('x.gone')).toBe('x.gone')
  })

  it('must be named x.<lowercase>, so it can never take a standard block’s name', () => {
    expect(() => printBlock({ kind: 'x.Totals' as 'x.t', label: '', on: true, after: 'totals', sheet: () => '', roll: () => '' })).toThrow()
  })
})

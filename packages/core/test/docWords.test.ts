import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { saveFormat, loadFormat } from '../src/services/formats.js'
import { STANDARD_RECEIPT, STANDARD_INVOICE, type DocFormat } from '../src/domain/docFormat.js'
import { buildReceipt, visibleLines, type ReceiptDoc } from '../src/domain/receipt.js'
import { buildInvoiceHtml } from '../src/domain/invoiceHtml.js'
import { WORDS, cleanWords, sayer, reword, standardWord } from '../src/domain/docWords.js'
import { COMPOSITION_STATEMENT, billWording } from '../src/domain/taxScheme.js'
import { rupees } from '../src/money.js'
import { fromUnits } from '../src/quantity.js'
import { freshDb, type Fixture } from './helpers.js'

/**
 * The shop's own words for what a bill prints: "Grand total" for "TOTAL", the
 * Rule 49 sentence in its own phrasing -- and blank always the standard words.
 */

const doc: ReceiptDoc = {
  shop: { name: 'TRT Stationery', phone: '9047191778', gstin: '33ALNPJ1906G1ZC' },
  docNo: 'INV/1',
  postingDate: '2026-12-08',
  customerName: 'Sri Vidya School',
  items: [{ name: 'Pen', qty: fromUnits(2), saleUnit: 'piece', rate: rupees(10), lineTotal: rupees(20), mrp: rupees(12) }],
  subtotal: rupees(20),
  discount: rupees(0),
  taxableTotal: rupees(20),
  cgst: rupees(0),
  sgst: rupees(0),
  igst: rupees(0),
  grandTotal: rupees(20),
  payments: [{ method: 'cash', amount: rupees(20), tendered: rupees(50) }],
}

const composition: ReceiptDoc = { ...doc, wording: billWording('composition'), schemeStatement: COMPOSITION_STATEMENT }

const roll = (d: ReceiptDoc, words: DocFormat['words'] = null) =>
  visibleLines(buildReceipt(d, { ...STANDARD_RECEIPT, words })).join('\n')

describe('the words on a roll', () => {
  it('prints the standard words when the shop has said nothing', () => {
    const text = roll(doc)
    expect(text).toContain('Ph: 9047191778')
    expect(text).toContain('TOTAL')
    expect(text).toContain('Change')
  })

  it('prints the shop\'s own words where it gave them', () => {
    const text = roll(doc, { total: 'NET', phone: 'Call', change: 'Balance', subtotal: 'Gross', mrp: 'M.R.P.', cash: 'Rokkam' })
    expect(text).toContain('Call 9047191778')
    expect(text).toContain('NET')
    expect(text).not.toContain('TOTAL')
    expect(text).toContain('Balance')
    expect(text).toContain('Gross')
    expect(text).toContain('M.R.P. 12.00')
    expect(text).toContain('Rokkam')
  })

  it('rewords the Rule 49 sentence and the title, and never leaves them out', () => {
    const mine = roll(composition, { composition: 'Composition dealer - no tax collected', 'title.bill_of_supply': 'BILL OF SUPPLY' })
    expect(mine).toContain('Composition dealer - no tax collected')
    expect(mine).toContain('BILL OF SUPPLY')
    expect(mine).not.toContain('not eligible')

    // Blank is the words of the rule, not nothing.
    expect(roll(composition, { composition: '   ' })).toContain('not eligible to collect tax')
  })

  it('leaves the sentence off when the shop switches it off, on both papers', () => {
    const off = (f: DocFormat): DocFormat => ({
      ...f, blocks: f.blocks.map((b) => (b.kind === 'title' ? { ...b, opts: { ...b.opts, schemeLine: false } } : b)),
    })
    const text = visibleLines(buildReceipt(composition, off(STANDARD_RECEIPT))).join(' | ')
    expect(text).toContain('Bill of Supply')
    expect(text).not.toContain('not eligible')
    expect(buildInvoiceHtml(composition, off(STANDARD_INVOICE))).not.toContain('not eligible')
  })

  it('keeps every line inside the paper, however long the word', () => {
    const lines = visibleLines(buildReceipt(doc, { ...STANDARD_RECEIPT, words: { qty: 'Quantity sold', total: 'The grand total due' } }))
    const mine = lines.filter((l) => /Quantity|grand/.test(l))
    expect(mine.length).toBeGreaterThan(0)
    for (const line of mine) expect(line.length, line).toBeLessThanOrEqual(42)
  })
})

describe('the words on a sheet', () => {
  it('prints the shop\'s own words and the reworded statement', () => {
    const html = buildInvoiceHtml(composition, {
      ...STANDARD_INVOICE,
      words: { total: 'Grand total', signatory: 'Proprietor', composition: 'Composition dealer' },
    })
    expect(html).toContain('Grand total')
    expect(html).toContain('Proprietor')
    expect(html).toContain('Composition dealer')
    expect(html).not.toContain('Authorised signatory')
  })

  it('is unchanged when the shop has said nothing', () => {
    expect(buildInvoiceHtml(doc, STANDARD_INVOICE)).toBe(buildInvoiceHtml(doc, { ...STANDARD_INVOICE, words: {} }))
  })
})

describe('what is kept', () => {
  it('keeps only known words, trimmed, and drops the blank ones', () => {
    expect(cleanWords({ total: '  NET ', nonsense: 'x', phone: '', cash: 5 })).toEqual({ total: 'NET' })
  })

  it('rewords only text that is a standard word', () => {
    expect(reword('Quotation', { 'title.invoice': 'Bill' })).toBe('Quotation')
    expect(reword('Invoice', { 'title.invoice': 'Bill' })).toBe('Bill')
    expect(sayer({ total: '' }, 'roll')('total')).toBe('TOTAL')
  })

  it('has one key per word', () => {
    expect(new Set(WORDS.map((w) => w.key)).size).toBe(WORDS.length)
    expect(standardWord('composition', 'roll')).toBe(COMPOSITION_STATEMENT)
  })
})

describe('a format with its own words', () => {
  let fx: Fixture
  beforeEach(async () => { fx = await freshDb() })
  afterEach(async () => { await fx.db.close() })

  it('keeps them through a save, and an unsaid format reads back with none', async () => {
    const saved = await saveFormat(fx.db, { actorId: fx.adminId }, {
      name: 'Mine', paper: 'thermal_80', kinds: ['bill'], blocks: STANDARD_RECEIPT.blocks,
      words: { total: 'NET', phone: '' },
    })
    expect(saved.ok).toBe(true)
    const back = await loadFormat(fx.db, (saved as { id: string }).id)
    expect(back?.words).toEqual({ total: 'NET' })

    const plain = await saveFormat(fx.db, { actorId: fx.adminId }, {
      name: 'Plain', paper: 'thermal_80', kinds: ['bill'], blocks: STANDARD_RECEIPT.blocks,
    })
    expect((await loadFormat(fx.db, (plain as { id: string }).id))?.words).toBeNull()
  })
})

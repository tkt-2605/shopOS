import { describe, it, expect } from 'vitest'
import { buildReceipt, previewLines, type ReceiptDoc } from '../src/domain/receipt.js'
import { finishRoll, needsDrawing, type DrawRequest } from '../src/domain/receipt/escpos.js'
import type { Raster } from '../src/domain/receipt/raster.js'
import { rupees, type Money } from '../src/money.js'
import { fromUnits } from '../src/quantity.js'

/**
 * Tamil on the roll. A thermal printer has no Tamil, so a shop that named its
 * items in Tamil got `?????` on every bill (10 Dec). Such a line is now drawn
 * by the app and sent as a picture; every other line is text as before.
 */

const doc = (itemName: string): ReceiptDoc => ({
  shop: { name: 'TRT Stationery', address: 'Perambalur 621212', phone: '9047191778', gstin: '33ALNPJ1906G1ZC' },
  docNo: 'INV/MR/26-27/00023',
  postingDate: '2026-09-12',
  cashier: 'admin',
  customerName: null,
  items: [{ name: itemName, qty: fromUnits(2), saleUnit: 'piece', rate: rupees(25), lineTotal: rupees(50) }],
  subtotal: rupees(50),
  discount: rupees(0),
  taxableTotal: rupees(50),
  cgst: 0 as Money,
  sgst: 0 as Money,
  igst: 0 as Money,
  grandTotal: rupees(50),
  payments: [{ method: 'cash', amount: rupees(50) }],
})

/** A drawer that records what it was asked and answers a small picture. */
function recording() {
  const asked: DrawRequest[] = []
  const draw = (line: DrawRequest): Raster => {
    asked.push(line)
    return { width: line.dots, height: 2, bits: new Uint8Array((line.dots / 8) * 2).fill(0xFF) }
  }
  return { asked, draw }
}

describe('Tamil on the roll', () => {
  it('knows which text the printer would lose', () => {
    expect(needsDrawing('பால் 1L')).toBe(true)
    expect(needsDrawing('Cafe — ₹ “quoted”')).toBe(true) // the rupee sign has no ASCII form
    expect(needsDrawing('Café — “quoted”')).toBe(false)
    expect(needsDrawing('Ball Pen Blue')).toBe(false)
  })

  it('draws the Tamil item line as a picture, with the columns it was laid out in', () => {
    const { asked, draw } = recording()
    const roll = buildReceipt(doc('பால் பாக்கெட்'), undefined, draw)
    const line = asked.find((a) => a.text.includes('பால்'))!
    expect(line).toBeTruthy()
    expect(line.columns).toBe(42)
    expect(line.dots).toBe(576)
    // No Tamil reaches the printer as text, and no question marks either.
    const lines = previewLines(roll)
    expect(lines.some((l) => l.raster && l.raster.width === 576)).toBe(true)
    expect(lines.some((l) => l.text.includes('?'))).toBe(false)
    // The quantity and amount line under it is still text.
    expect(lines.some((l) => l.text.includes('50.00'))).toBe(true)
  })

  it('folds as before when nothing can draw, so the bill still prints', () => {
    const roll = buildReceipt(doc('பால்'))
    expect(previewLines(roll).some((l) => l.text.includes('????'))).toBe(true)
  })

  it('leaves an English bill byte for byte as it was, drawer or not', () => {
    const { asked, draw } = recording()
    expect(buildReceipt(doc('Ball Pen Blue'), undefined, draw)).toBe(buildReceipt(doc('Ball Pen Blue')))
    expect(asked).toHaveLength(0)
  })

  it('tells the drawer how the line is set: centred, banner, condensed', () => {
    const { asked, draw } = recording()
    const roll = '\x1B@\x1Ba\x01\x1B!\x38சிவா கடை\x1B!\x00\n\x1Ba\x00\x1B!\x01நன்றி\n'
    finishRoll(roll, { columns: 42, dots: 576 }, draw)
    expect(asked[0]).toMatchObject({ text: 'சிவா கடை', align: 'centre', banner: true, columns: 21 })
    expect(asked[1]).toMatchObject({ text: 'நன்றி', align: 'left', small: true, columns: 56 })
  })

  it('keeps the style codes, so what follows a drawn line prints as it did', () => {
    const { draw } = recording()
    const out = finishRoll('\x1B!\x38சிவா\x1B!\x00\nTotal\n', { columns: 42, dots: 576 }, draw)
    // The banner is switched off again before "Total", as it was.
    expect(out.indexOf('\x1B!\x00')).toBeLessThan(out.indexOf('Total'))
    expect(out.endsWith('Total\n')).toBe(true)
  })

  it('a line the drawer cannot draw prints folded', () => {
    const out = finishRoll('பால்\n', { columns: 42, dots: 576 }, () => null)
    expect(out).toBe('????\n')
  })
})

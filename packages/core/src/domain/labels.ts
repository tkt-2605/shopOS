import { barcodeFor } from './barcode.js'
import { formatWithSymbol, type Money } from '../money.js'

/**
 * Price labels with a barcode, as a page to print: an A4 sheet of stickers,
 * or a roll in a label printer, one row of labels to a page.
 *
 * The first feature built through the Phase 2 seams (roadmap): it needs no
 * table, no migration and no switch -- every shop can print labels -- and it
 * touches the counter nowhere. What it scans as is the item's own barcode, so
 * a label printed here is found at the counter like the pack's own.
 *
 * Pure: an HTML document, printed by the app's ordinary print path.
 */

export type LabelLayout = 'a4-65' | 'a4-65-novajet' | 'a4-40' | 'a4-40-novajet' | 'roll-50x25' | 'roll-38x25' | 'roll-47x32-2up'

export interface Sheet {
  name: string
  /** Page size in mm, and how the labels sit on it. */
  page: { w: number; h: number }
  cols: number
  rows: number
  label: { w: number; h: number }
  /** Top-left of the first label, and the gaps between them, in mm. */
  top: number
  left: number
  gapX: number
  gapY: number
}

export const LAYOUTS: Record<LabelLayout, Sheet> = {
  'a4-65': { name: 'A4 sheet, 65 labels (38.1 × 21.2 mm, Avery L7651)', page: { w: 210, h: 297 }, cols: 5, rows: 13, label: { w: 38.1, h: 21.2 }, top: 10.7, left: 4.65, gapX: 2.5, gapY: 0 },
  /* Novajet MPL 65L, sold in India as 38 × 21 mm (some listings say 37.5).
     Avery's 38.1 × 21.2 drifts 2.6 mm by the last row on it (10 Dec). The
     margins are the sheet's leftover split evenly, which a shop then trues up
     by a millimetre with the test sheet. */
  'a4-65-novajet': { name: 'A4 sheet, 65 labels (Novajet 65L, 38 × 21 mm)', page: { w: 210, h: 297 }, cols: 5, rows: 13, label: { w: 38, h: 21 }, top: 12, left: 5, gapX: 2, gapY: 0 }, // TechNova's table: top 12, side 5, pitch 40 x 21
  'a4-40': { name: 'A4 sheet, 40 labels (48 × 25 mm)', page: { w: 210, h: 297 }, cols: 4, rows: 10, label: { w: 48.5, h: 25.4 }, top: 21.5, left: 8.0, gapX: 0, gapY: 0 },
  // TechNova's table: top 3, side 4.5, pitch 40.5 x 36.5, 5 across, 8 down.
  'a4-40-novajet': { name: 'A4 sheet, 40 labels (Novajet 40L, 39 × 35 mm)', page: { w: 210, h: 297 }, cols: 5, rows: 8, label: { w: 39, h: 35 }, top: 3, left: 4.5, gapX: 1.5, gapY: 1.5 },
  'roll-50x25': { name: 'Label printer, 50 × 25 mm', page: { w: 50, h: 25 }, cols: 1, rows: 1, label: { w: 50, h: 25 }, top: 0, left: 0, gapX: 0, gapY: 0 },
  'roll-38x25': { name: 'Label printer, 38 × 25 mm', page: { w: 38, h: 25 }, cols: 1, rows: 1, label: { w: 38, h: 25 }, top: 0, left: 0, gapX: 0, gapY: 0 },
  /* Two across a roll: each page is one row of two. The 3 mm between them is
     the usual liner; a roll that differs is trued up with the test sheet. Set
     the printer's paper to 97 x 32 mm. */
  'roll-47x32-2up': { name: 'Label printer, 2 across, 47 × 32 mm', page: { w: 97, h: 32 }, cols: 2, rows: 1, label: { w: 47, h: 32 }, top: 0, left: 0, gapX: 3, gapY: 0 },
}

export interface LabelItem {
  name: string
  price: Money
  /** Shown when it is more than the price: "MRP ₹90". */
  mrp: Money | null
  /** The item's barcode; a label with none, or one no barcode can carry, has no bars. */
  code: string | null
  /** How many labels of this item. */
  copies: number
}

export interface Labels {
  html: string
  /** How many labels the pages hold, and how many pages. */
  count: number
  pages: number
  /** Items printed without bars, because they have no code a barcode can carry. */
  withoutBars: string[]
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

/** The measurements a shop can true up for its own sheet and printer, in mm. */
export interface SheetAdjust {
  top?: number
  left?: number
  labelW?: number
  labelH?: number
  gapX?: number
  gapY?: number
}

/** A layout with a shop's own measurements laid over it. Anything not given, or not a sane number, is the layout's. */
export function adjustedSheet(layout: LabelLayout, adjust: SheetAdjust = {}): Sheet {
  const base = LAYOUTS[layout]
  const pick = (v: number | undefined, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback
  return {
    ...base,
    top: pick(adjust.top, base.top, 0, 60),
    left: pick(adjust.left, base.left, 0, 60),
    label: { w: pick(adjust.labelW, base.label.w, 5, base.page.w), h: pick(adjust.labelH, base.label.h, 5, base.page.h) },
    gapX: pick(adjust.gapX, base.gapX, 0, 30),
    gapY: pick(adjust.gapY, base.gapY, 0, 30),
  }
}

/** The bars as SVG, with the quiet zone each side a scanner needs. */
function bars(modules: string): string {
  const quiet = 10
  const width = modules.length + quiet * 2
  let rects = ''
  for (let i = 0; i < modules.length;) {
    if (modules[i] !== '1') { i++; continue }
    let j = i
    while (modules[j] === '1') j++
    rects += `<rect x="${i + quiet}" y="0" width="${j - i}" height="40"/>`
    i = j
  }
  return `<svg class="bars" viewBox="0 0 ${width} 40" preserveAspectRatio="none">${rects}</svg>`
}

/**
 * The page for `items`. `skip` leaves that many labels blank at the start of
 * an A4 sheet, for a sheet already partly used.
 */
export function labelsHtml(input: {
  items: readonly LabelItem[]
  layout: LabelLayout
  skip?: number
  /** The shop's own measurements for this sheet. */
  adjust?: SheetAdjust
  /** Each label outlined and numbered: a test sheet, printed on plain paper and held against a sticker sheet. */
  test?: boolean
}): Labels {
  const sheet = adjustedSheet(input.layout, input.adjust)
  const perPage = sheet.cols * sheet.rows
  const skip = perPage > 1 ? Math.max(0, Math.min(perPage - 1, Math.floor(input.skip ?? 0))) : 0
  const withoutBars: string[] = []
  const cells: string[] = Array.from({ length: skip }, () => '')

  if (input.test) {
    for (let n = 1; n <= perPage; n++) cells.push(`<div class="test">${n}</div>`)
  }

  for (const item of input.test ? [] : input.items) {
    const drawn = item.code ? barcodeFor(item.code) : null
    if (!drawn) withoutBars.push(item.name)
    const mrp = item.mrp !== null && item.mrp > item.price ? `<span class="mrp">MRP ${esc(formatWithSymbol(item.mrp))}</span>` : ''
    const cell = `<div class="name">${esc(item.name)}</div>`
      + `<div class="price">${esc(formatWithSymbol(item.price))}${mrp}</div>`
      + (drawn ? `${bars(drawn.modules)}<div class="code">${esc(item.code!.trim())}</div>` : '')
    for (let n = 0; n < Math.max(0, Math.floor(item.copies)); n++) cells.push(cell)
  }

  const count = input.test ? 0 : cells.length - skip
  const pages: string[][] = []
  for (let i = 0; i < cells.length; i += perPage) pages.push(cells.slice(i, i + perPage))

  const mm = (n: number) => `${n}mm`
  const css = `
@page { size: ${mm(sheet.page.w)} ${mm(sheet.page.h)}; margin: 0 }
* { box-sizing: border-box; margin: 0; padding: 0 }
body { font-family: Arial, Helvetica, 'Nirmala UI', sans-serif; color: #000 }
.page { width: ${mm(sheet.page.w)}; height: ${mm(sheet.page.h)}; padding: ${mm(sheet.top)} 0 0 ${mm(sheet.left)};
  display: grid; grid-template-columns: repeat(${sheet.cols}, ${mm(sheet.label.w)}); grid-auto-rows: ${mm(sheet.label.h)};
  column-gap: ${mm(sheet.gapX)}; row-gap: ${mm(sheet.gapY)}; page-break-after: always; overflow: hidden }
.page:last-child { page-break-after: auto }
.label { width: ${mm(sheet.label.w)}; height: ${mm(sheet.label.h)}; padding: 1mm 1.5mm; overflow: hidden;
  display: flex; flex-direction: column; align-items: center; text-align: center }
.name { font-size: 7pt; line-height: 1.15; max-height: 2.3em; overflow: hidden; width: 100% }
.price { font-size: 10pt; font-weight: bold; line-height: 1.2 }
.mrp { font-size: 6pt; font-weight: normal; margin-left: 1.5mm; text-decoration: line-through }
.bars { width: 100%; flex: 1; min-height: 4mm }
.bars rect { fill: #000 }
.code { font-size: 6pt; letter-spacing: 0.5pt; line-height: 1 }${input.test ? `
.label { outline: 0.2mm solid #000; outline-offset: -0.1mm; justify-content: center }
.test { font-size: 9pt }` : ''}`

  const body = pages.map((page) =>
    `<div class="page">${page.map((c) => `<div class="label">${c}</div>`).join('')}</div>`).join('')
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Labels</title><style>${css}</style></head><body>${body}</body></html>`
  return { html, count, pages: pages.length, withoutBars }
}

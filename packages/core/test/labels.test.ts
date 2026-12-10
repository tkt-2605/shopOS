import { describe, it, expect } from 'vitest'
import { labelsHtml, LAYOUTS } from '../src/domain/labels.js'
import { rupees } from '../src/money.js'

/** Price labels as a page to print: how many, on how many pages, and what each says. */

const pen = { name: 'Reynolds pen <blue>', price: rupees(10), mrp: rupees(12), code: '8901234567890', copies: 3 }
const loose = { name: 'Loose rubber band', price: rupees(5), mrp: null, code: null, copies: 2 }

describe('labels', () => {
  it('Novajet 65L matches the makers table: top 12, side 5, pitch 40 x 21 mm', () => {
    const s = LAYOUTS['a4-65-novajet']
    expect([s.top, s.left, s.label.w + s.gapX, s.label.h + s.gapY, s.cols, s.rows]).toEqual([12, 5, 40, 21, 5, 13])
  })

  it('prints each item as many times as asked, on one A4 sheet when they fit', () => {
    const l = labelsHtml({ items: [pen, loose], layout: 'a4-65' })
    expect(l.count).toBe(5)
    expect(l.pages).toBe(1)
    expect((l.html.match(/class="label"/g) ?? []).length).toBe(5)
  })

  it('draws bars for an item with a code and says which have none', () => {
    const l = labelsHtml({ items: [pen, loose], layout: 'a4-65' })
    expect((l.html.match(/<svg class="bars"/g) ?? []).length).toBe(3)
    expect(l.withoutBars).toEqual(['Loose rubber band'])
  })

  it('shows MRP only when it is above the price, and escapes the name', () => {
    const l = labelsHtml({ items: [pen], layout: 'roll-50x25' })
    expect(l.html).toContain('MRP ₹12.00')
    expect(l.html).toContain('Reynolds pen &lt;blue&gt;')
    expect(labelsHtml({ items: [{ ...pen, mrp: rupees(10) }], layout: 'roll-50x25' }).html).not.toContain('MRP')
  })

  it('Novajet 40L matches the makers table: top 3, side 4.5, pitch 40.5 x 36.5 mm', () => {
    const s = LAYOUTS['a4-40-novajet']
    expect([s.top, s.left, s.label.w + s.gapX, s.label.h + s.gapY, s.cols, s.rows]).toEqual([3, 4.5, 40.5, 36.5, 5, 8])
    expect(s.top + (s.rows - 1) * (s.label.h + s.gapY) + s.label.h).toBeLessThanOrEqual(s.page.h)
  })

  it('puts two labels to a page on a two-across roll, side by side', () => {
    const s = LAYOUTS['roll-47x32-2up']
    expect(s.left + s.cols * s.label.w + (s.cols - 1) * s.gapX).toBe(s.page.w)
    const l = labelsHtml({ items: [{ ...pen, copies: 3 }], layout: 'roll-47x32-2up' })
    expect(l.pages).toBe(2)
    expect(l.html).toContain('size: 97mm 32mm')
  })

  it('puts one label to a page on a roll, and a sheet’s worth to a page on A4', () => {
    expect(labelsHtml({ items: [pen], layout: 'roll-38x25' }).pages).toBe(3)
    const many = labelsHtml({ items: [{ ...pen, copies: 66 }], layout: 'a4-65' })
    expect(many.pages).toBe(2)
    expect(LAYOUTS['a4-65'].cols * LAYOUTS['a4-65'].rows).toBe(65)
  })

  it('leaves the used labels of a part-used sheet blank, and ignores that on a roll', () => {
    const l = labelsHtml({ items: [{ ...pen, copies: 1 }], layout: 'a4-65', skip: 10 })
    expect((l.html.match(/<div class="label"><\/div>/g) ?? []).length).toBe(10)
    expect(l.count).toBe(1)
    expect(labelsHtml({ items: [{ ...pen, copies: 1 }], layout: 'roll-50x25', skip: 10 }).pages).toBe(1)
  })
})

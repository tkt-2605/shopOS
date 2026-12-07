import { describe, it, expect } from 'vitest'
import {
  ean13CheckDigit, isEan13, ean13Modules, code128Values, code128Modules, fitsCode128, CODE128_TABLE, barcodeFor,
} from '../src/domain/barcode.js'

/**
 * The barcodes drawn on labels, held to the standards' own rules: a label that
 * prints and does not scan is worse than no label, because the cashier trusts it.
 */

describe('EAN-13', () => {
  it('works out the check digit, with the standard examples', () => {
    expect(ean13CheckDigit('400638133393')).toBe(1) // 4006381333931
    expect(ean13CheckDigit('890123456789')).toBe(0) // 8901234567890: 8+27+0+3+2+9+4+15+6+21+8+27 = 130
    expect(isEan13('4006381333931')).toBe(true)
    expect(isEan13('4006381333932')).toBe(false)
    expect(isEan13('400638133393')).toBe(false)
  })

  it('draws 95 modules: guards at both ends and in the middle', () => {
    const m = ean13Modules('4006381333931')
    expect(m).toHaveLength(95)
    expect(m.slice(0, 3)).toBe('101')
    expect(m.slice(45, 50)).toBe('01010')
    expect(m.slice(92)).toBe('101')
  })

  it('draws the first digit by the parity of the left half, as the standard says', () => {
    /* 4006381333931: first digit 4 is LGLLGG. Left digits 0,0,6,3,8,1.
       L0 = 0001101, G0 = 0100111, L6 = 0101111, L3 = 0111101, G8 = 0001001, G1 = 0110011. */
    const left = ean13Modules('4006381333931').slice(3, 45)
    expect(left).toBe('0001101' + '0100111' + '0101111' + '0111101' + '0001001' + '0110011')
    /* Right digits 3,3,3,9,3,1 in R: complements of L. R3 = 1000010, R9 = 1110100, R1 = 1100110. */
    expect(ean13Modules('4006381333931').slice(50, 92)).toBe('1000010'.repeat(3) + '1110100' + '1000010' + '1100110')
  })
})

describe('Code 128', () => {
  it('has the standard’s 107 symbols, each 11 modules wide but the 13-module stop, three bars each', () => {
    expect(CODE128_TABLE).toHaveLength(107)
    for (const [i, widths] of CODE128_TABLE.entries()) {
      const total = [...widths].reduce((n, w) => n + Number(w), 0)
      expect(total, `symbol ${i}`).toBe(i === 106 ? 13 : 11)
      // Bars are the even positions: their widths sum to an even number in every symbol (the standard's own check).
      const bars = [...widths].filter((_, j) => j % 2 === 0).reduce((n, w) => n + Number(w), 0)
      expect(bars % 2, `symbol ${i}`).toBe(0)
    }
    expect(new Set(CODE128_TABLE).size).toBe(107)
  })

  it('starts in set B and ends with the check symbol and the stop', () => {
    // "PJJ123C": 104 + 48*1 + 42*2 + 42*3 + 17*4 + 18*5 + 19*6 + 35*7 = 879, and 879 mod 103 = 55.
    expect(code128Values('PJJ123C')).toEqual([104, 48, 42, 42, 17, 18, 19, 35, 55, 106])
  })

  it('draws 11 modules a symbol and 13 for the stop, starting and ending on a bar', () => {
    const m = code128Modules('PEN-01')
    expect(m).toHaveLength(11 * (1 + 6 + 1) + 13)
    expect(m[0]).toBe('1')
    expect(m.at(-1)).toBe('1')
  })

  it('carries printable ASCII only, up to 40 characters', () => {
    expect(fitsCode128('PEN-01')).toBe(true)
    expect(fitsCode128('')).toBe(false)
    expect(fitsCode128('pen½')).toBe(false)
    expect(fitsCode128('x'.repeat(41))).toBe(false)
  })
})

describe('which barcode a code is drawn as', () => {
  it('a real EAN-13 as one, anything else as Code 128, and nothing for what neither can carry', () => {
    expect(barcodeFor('8901234567890')?.symbology).toBe('ean13')
    expect(barcodeFor('8901234567893')?.symbology).toBe('code128') // thirteen digits, wrong check digit
    expect(barcodeFor('ITEM-0042')?.symbology).toBe('code128')
    expect(barcodeFor('₹ pen')).toBeNull()
  })
})

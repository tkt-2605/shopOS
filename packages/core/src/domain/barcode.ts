/**
 * Barcodes as bars, for printing labels: EAN-13 for the thirteen-digit codes
 * printed on most packs in India (and the 890 codes a shop is given), Code 128
 * for anything else a shop has typed or invented.
 *
 * Written here rather than taken from a package, because nothing can be
 * downloaded where this is built, and because what is drawn has to scan at
 * the counter: each encoder is the standard's own tables, and the tests hold
 * them to the standard's rules (module counts, guard patterns, check digits).
 *
 * Pure. A drawing is a string of modules, `1` a bar and `0` a space, read left
 * to right; `labels.ts` turns it into SVG.
 */

/* ── EAN-13 ──────────────────────────────────────────────────────────────── */

const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011']
const R = L.map((code) => [...code].map((b) => (b === '1' ? '0' : '1')).join(''))
const G = R.map((code) => [...code].reverse().join(''))
/** Which of L and G each of the six left digits uses, chosen by the first digit, which is not drawn. */
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL']

/** The thirteenth digit for twelve. */
export function ean13CheckDigit(twelve: string): number {
  if (!/^\d{12}$/.test(twelve)) throw new Error('an EAN-13 check digit is worked out from twelve digits')
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(twelve[i]) * (i % 2 === 0 ? 1 : 3)
  return (10 - (sum % 10)) % 10
}

/** Thirteen digits whose last is the check digit of the twelve before it. */
export function isEan13(code: string): boolean {
  return /^\d{13}$/.test(code) && ean13CheckDigit(code.slice(0, 12)) === Number(code[12])
}

/** 95 modules: guard, six left digits, centre, six right digits, guard. */
export function ean13Modules(code: string): string {
  if (!isEan13(code)) throw new Error(`${code} is not an EAN-13 code`)
  const parity = PARITY[Number(code[0])]!
  let out = '101'
  for (let i = 1; i <= 6; i++) out += (parity[i - 1] === 'L' ? L : G)[Number(code[i])]
  out += '01010'
  for (let i = 7; i <= 12; i++) out += R[Number(code[i])]
  return out + '101'
}

/* ── Code 128 ───────────────────────────────────────────────────────────── */

/**
 * The 107 symbols, as the widths of bar, space, bar, space, bar, space (the
 * stop has a seventh, a final bar). Symbol values 0-102 are data, 103-105 the
 * three start codes, 106 the stop. From the standard (ISO/IEC 15417).
 */
const CODE128 = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
]
const START_B = 104
const STOP = 106

/** The text Code 128 set B can carry: printable ASCII, space to tilde. */
export function fitsCode128(text: string): boolean {
  return text.length > 0 && text.length <= 40 && /^[\x20-\x7e]+$/.test(text)
}

/** The symbol values for `text` in set B, with the start, the check symbol and the stop. */
export function code128Values(text: string): number[] {
  if (!fitsCode128(text)) throw new Error('Code 128 here carries up to 40 printable ASCII characters')
  const data = [...text].map((ch) => ch.charCodeAt(0) - 32)
  const check = (START_B + data.reduce((sum, v, i) => sum + v * (i + 1), 0)) % 103
  return [START_B, ...data, check, STOP]
}

/** 11 modules a symbol, 13 for the stop. */
export function code128Modules(text: string): string {
  let out = ''
  for (const value of code128Values(text)) {
    const widths = CODE128[value]!
    for (let i = 0; i < widths.length; i++) out += (i % 2 === 0 ? '1' : '0').repeat(Number(widths[i]))
  }
  return out
}

/** For a test: the table, so its widths can be held to the standard's sums. */
export const CODE128_TABLE: readonly string[] = CODE128

/* ── which one ──────────────────────────────────────────────────────────── */

export type Symbology = 'ean13' | 'code128'

/** A real EAN-13 is drawn as one, since every scanner reads it fastest; anything else as Code 128. */
export function barcodeFor(code: string): { symbology: Symbology; modules: string } | null {
  const trimmed = code.trim()
  if (isEan13(trimmed)) return { symbology: 'ean13', modules: ean13Modules(trimmed) }
  if (fitsCode128(trimmed)) return { symbology: 'code128', modules: code128Modules(trimmed) }
  return null
}

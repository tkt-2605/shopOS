/**
 * Quantities are integers scaled by 10^4, in the product's base unit.
 * Floats here caused the original system's stock preflight to reject sales
 * of fractional-kg items it actually had in stock.
 */

export const QTY_SCALE = 10_000
const DECIMALS = 4

export type Qty = number & { readonly __qty: unique symbol }

export const QTY_ZERO = 0 as Qty

export function qty(scaled: number): Qty {
  if (!Number.isInteger(scaled)) throw new RangeError(`qty must be scaled integer, got ${scaled}`)
  if (!Number.isSafeInteger(scaled)) throw new RangeError(`qty out of safe range: ${scaled}`)
  return scaled as Qty
}

export function fromUnits(units: number): Qty {
  return qty(Math.round(units * QTY_SCALE))
}

export function parseQty(input: string): Qty | null {
  const cleaned = input.replace(/[,\s]/g, '')
  if (cleaned === '' || !/^-?\d*\.?\d*$/.test(cleaned)) return null
  const n = Number(cleaned)
  if (!Number.isFinite(n)) return null
  // A 13-digit barcode scanned into a quantity box is typing, not a quantity:
  // too big to hold is "not a number", never a RangeError at the counter.
  const scaled = Math.round(n * QTY_SCALE)
  return Number.isSafeInteger(scaled) ? qty(scaled) : null
}

/**
 * The most anyone types for one line: 99,999 of the unit, either way. Past it
 * the digits are a barcode scanned into a quantity box -- a cashier clicks a
 * line's quantity and then scans the next packet -- not a count. Seen at KS on
 * 13-14 Dec: the line took the barcode as its quantity and the bill screen
 * fell over.
 */
export const MOST_TYPED_UNITS = 99_999

/**
 * Whether text typed into a quantity box is a number past `MOST_TYPED_UNITS`.
 * Text that is not a number yet ("", "-", ".") is not: the screen reads it as 0
 * while it is being typed.
 */
export function pastTypedLimit(input: string): boolean {
  const cleaned = input.replace(/[,\s]/g, '')
  if (!/^-?\d*\.?\d*$/.test(cleaned)) return false
  const n = Number(cleaned)
  if (Number.isNaN(n)) return false
  return !(Math.abs(n) <= MOST_TYPED_UNITS)
}

/**
 * `fromUnits` for a figure a person typed: one past `MOST_TYPED_UNITS`, or not
 * a number at all, is no quantity (zero) rather than a RangeError in the middle
 * of drawing a screen. The services refuse a zero line where it matters, with a
 * message, at Save or Pay.
 */
export function fromTypedUnits(units: number): Qty {
  return Number.isFinite(units) && Math.abs(units) <= MOST_TYPED_UNITS ? fromUnits(units) : QTY_ZERO
}

export function toUnits(q: Qty): number {
  return q / QTY_SCALE
}

export function addQty(...qs: Qty[]): Qty {
  return qty(qs.reduce<number>((a, b) => a + b, 0))
}

export function subQty(a: Qty, b: Qty): Qty {
  return qty(a - b)
}

export function negQty(q: Qty): Qty {
  return qty(-q)
}

export function cmpQty(a: Qty, b: Qty): -1 | 0 | 1 {
  return a < b ? -1 : a > b ? 1 : 0
}

export function isPositive(q: Qty): boolean {
  return q > 0
}

/** Exact, because both sides are integers. This is the stock preflight check. */
export function hasAtLeast(available: Qty, required: Qty): boolean {
  return available >= required
}

/** Converts a quantity expressed in a sale unit into base units. */
export function toBaseUnits(saleQty: Qty, baseUnitsPerSaleUnit: Qty): Qty {
  return qty(Math.round((saleQty * baseUnitsPerSaleUnit) / QTY_SCALE))
}

export function formatQty(q: Qty): string {
  const s = (q / QTY_SCALE).toFixed(DECIMALS)
  return s.replace(/\.?0+$/, '')
}

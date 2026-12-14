import { useRef } from 'react'
import { Quantity } from '@shopos/core'

/**
 * A quantity box that a barcode cannot be scanned into.
 *
 * A cashier clicks a line's quantity, then scans the next packet: the scanner
 * types its digits into the box one by one, and the line's quantity becomes the
 * barcode (KS, 13-14 Dec, "qty out of safe range"). A scanner's digits come too
 * fast to see, so the box cannot just refuse the digit that goes past
 * `MOST_TYPED_UNITS` -- the five before it would be left as the quantity.
 *
 * Instead: the moment the text goes past the limit, the box goes back to what
 * it held when the cashier came into it, and stays there while keys keep coming
 * faster than a person types (the rest of the scan). The quantity is as it was.
 */
export const SCAN_GAP_MS = 250

export interface QtyGuard {
  /** Call when the box gains focus, with what it holds. */
  focus(value: string): void
  /** The text the box should hold after this change. */
  next(text: string): string
}

export function qtyGuard(now: () => number = Date.now): QtyGuard {
  let atFocus = ''
  let shut = 0
  return {
    focus(value) { atFocus = value; shut = 0 },
    next(text) {
      const t = now()
      if (t < shut || Quantity.pastTypedLimit(text)) {
        shut = t + SCAN_GAP_MS
        return atFocus
      }
      return text
    },
  }
}

/** One guard for a table's quantity boxes: only one has focus at a time. */
export function useQtyGuard(): QtyGuard {
  const guard = useRef<QtyGuard | null>(null)
  if (guard.current === null) guard.current = qtyGuard()
  return guard.current
}

import { useRef } from 'react'
import { Quantity } from '@shopos/core'

/**
 * A quantity box that a barcode cannot be scanned into -- and that passes the
 * scan on to where it belongs.
 *
 * A cashier clicks a line's quantity, then scans the next packet: the scanner
 * types its digits into the box one by one, and the line's quantity becomes the
 * barcode (KS, 13-14 Dec, "qty out of safe range"). A scanner's digits come too
 * fast to see, so the box cannot just refuse the digit that goes past
 * `MOST_TYPED_UNITS` -- the five before it would be left as the quantity.
 *
 * So the moment the text goes past the limit, the box goes back to what it
 * held when the cashier came into it, and stays there while keys keep coming
 * faster than a person types (the rest of the scan). The quantity is as it was.
 *
 * And the scan is not lost (17 Dec: "I change the quantity, then have to click
 * the scan box again"). A scanner types every key within a few milliseconds of
 * the last and ends with Enter; a person's keys are a tenth of a second apart
 * or more. A run like that ending in Enter is a scan: the box keeps the
 * quantity it held before the run, and the code goes to the screen's scan box
 * as if scanned there. Enter or Escape typed by a person means the quantity is
 * done: the cursor goes back to the scan box for the next packet.
 */
export const SCAN_GAP_MS = 250

/** The most time between two of a scanner's keys. A person typing fast is near 100 ms. */
export const SCANNER_KEY_GAP_MS = 50

/** The fewest keys a scan has: the shortest code a shop prints is longer. */
export const SCAN_MIN_KEYS = 4

/** What a key in a quantity box comes to. */
export type QtyKey =
  /** A scan: put `restore` back in the box, and take `code` as a scan. */
  | { kind: 'scan'; code: string; restore: string }
  /** The person is done with this quantity: back to the scan box. */
  | { kind: 'done' }
  /** Nothing for the screen to do. */
  | null

export interface QtyGuard {
  /** Call when the box gains focus, with what it holds. */
  focus(value: string): void
  /** The text the box should hold after this change. */
  next(text: string): string
  /** Call on keydown, with the key and what the box holds before it lands. */
  key(key: string, value: string): QtyKey
}

export function qtyGuard(now: () => number = Date.now): QtyGuard {
  let atFocus = ''
  let shut = 0
  /* The keys of the run being typed now, and the box as it was before it. */
  let run: string[] = []
  let before = ''
  let last = -Infinity
  return {
    focus(value) {
      atFocus = value
      shut = 0
      run = []
      last = -Infinity
    },
    next(text) {
      const t = now()
      if (t < shut || Quantity.pastTypedLimit(text)) {
        shut = t + SCAN_GAP_MS
        return atFocus
      }
      return text
    },
    key(key, value) {
      const t = now()
      const quick = t - last <= SCANNER_KEY_GAP_MS
      if (key.length === 1) {
        if (!quick) {
          run = []
          before = value
        }
        run.push(key)
        last = t
        return null
      }
      if (key === 'Enter') {
        const scanned = quick && run.length >= SCAN_MIN_KEYS ? run.join('') : null
        run = []
        last = -Infinity
        if (scanned !== null) {
          atFocus = before
          return { kind: 'scan', code: scanned, restore: before }
        }
        return { kind: 'done' }
      }
      run = []
      last = -Infinity
      return key === 'Escape' ? { kind: 'done' } : null
    },
  }
}

/** One guard for a table's quantity boxes: only one has focus at a time. */
export function useQtyGuard(): QtyGuard {
  const guard = useRef<QtyGuard | null>(null)
  if (guard.current === null) guard.current = qtyGuard()
  return guard.current
}

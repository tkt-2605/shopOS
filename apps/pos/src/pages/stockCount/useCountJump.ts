import { useEffect, useState } from 'react'
import { productIdsForBarcode, type CountSheet, type SqlDriver } from '@shopos/core'
import { useCodeIds } from '../../ui/useCodeIds'

type Line = CountSheet['lines'][number]

/** The box a scan lands in, and where it goes back to after a count. */
export const COUNT_SEARCH = 'count-search'

/**
 * Scanning at the count sheet: scan a pack, count the shelf, scan the next.
 *
 * The jump box matches a code on any of an item's barcodes -- a second code, a
 * case's, a variant's -- not only the one the sheet prints (`productIdsForBarcode`).
 * Enter, which every scanner sends after the code, goes to the one line it
 * means: the box is emptied for the next scan, the line is put on screen even
 * if "Only what is left" hides it (it may need counting again), and its
 * Counted box takes the figure. Enter there records it and comes back here.
 * A code on several items leaves them listed to choose from.
 */
export function useCountJump(db: SqlDriver, sheet: CountSheet | null, term: string, setTerm: (t: string) => void) {
  const codeIds = useCodeIds(db, term)
  const [jumped, setJumped] = useState<string | null>(null)

  /* After the line is on screen: its Counted box, ready to be typed over. */
  useEffect(() => {
    if (jumped === null) return
    const box = [...document.querySelectorAll<HTMLInputElement>('input[data-count-line]')].find((i) => i.dataset['countLine'] === jumped)
    box?.scrollIntoView?.({ block: 'center' })
    box?.focus()
    box?.select()
  }, [jumped])

  /** Whether a line answers the box: by name, code or printed barcode, or by any of its barcodes. */
  const matches = (l: Line, needle: string, ids: ReadonlySet<string>) =>
    ids.has(l.productId)
    || l.productName.toLowerCase().includes(needle)
    || (l.code ?? '').toLowerCase().includes(needle)
    || (l.barcode ?? '').toLowerCase().includes(needle)

  async function enter() {
    const code = term.trim()
    if (!sheet || code === '') return
    /* Asked again here: a scanner's Enter comes before the lookup above has answered. */
    const ids = new Set(await productIdsForBarcode(db, code).catch(() => [] as string[]))
    const byCode = sheet.lines.filter((l) => ids.has(l.productId))
    const found = byCode.length > 0 ? byCode : sheet.lines.filter((l) => matches(l, code.toLowerCase(), ids))
    if (found.length !== 1) return
    setJumped(null)
    setTerm('')
    // A fresh id each time, so scanning the same pack twice jumps twice.
    queueMicrotask(() => setJumped(found[0]!.productId))
  }

  /** Enter in a Counted box: record it (on blur) and go back for the next scan. */
  function counted(box: HTMLInputElement) {
    box.blur()
    setJumped(null)
    document.getElementById(COUNT_SEARCH)?.focus()
  }

  return {
    /** Whether a line is shown for what is in the box. */
    shows: (l: Line) => {
      const needle = term.trim().toLowerCase()
      return needle === '' || matches(l, needle, codeIds)
    },
    /** The line just jumped to, shown even where a filter would hide it. */
    jumped,
    enter,
    counted,
  }
}

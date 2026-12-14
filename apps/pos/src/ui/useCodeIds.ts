import { useEffect, useState } from 'react'
import { productIdsForBarcode, type SqlDriver } from '@shopos/core'

/**
 * The items whose codes include what is typed in a search box -- any of their
 * codes, a case's or a variant's, matched whole as the counter matches a scan
 * (`productIdsForBarcode`). For a box that otherwise searches by name. Empty
 * while nothing that could be a code is typed.
 *
 * A scanner's Enter can arrive before this has answered, so a box that acts on
 * Enter asks `productIdsForBarcode` itself there.
 */
export function useCodeIds(db: SqlDriver, typed: string): ReadonlySet<string> {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    let live = true
    const code = typed.trim()
    if (code.length < 3 || /\s/.test(code)) {
      setIds(new Set())
      return
    }
    void productIdsForBarcode(db, code).then((found) => { if (live) setIds(new Set(found)) }).catch(() => undefined)
    return () => { live = false }
  }, [db, typed])
  return ids
}

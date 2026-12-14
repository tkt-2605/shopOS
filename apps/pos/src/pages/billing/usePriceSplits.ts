import { useEffect, useState } from 'react'
import { Quantity, businessDate, priceSplitsOf, type Batches, type SqlDriver } from '@shopos/core'
import type { Cart, CartLine } from '../../core/useBillTabs'
import { splitByPrice } from './cart'

/**
 * The lines on the bill that want more than their own price holds while the
 * shelf has the item at another price, by line key (070, `allocateAtPrice`).
 *
 * The same question `submitBill` asks before it takes money, asked as the
 * cart changes so the line can say so and offer the split before Pay. Empty
 * for every item whose stock is all at one price, which is nearly all of them.
 */
export function usePriceSplits(
  db: SqlDriver,
  lines: readonly CartLine[],
  patch: (change: (cart: Cart) => Cart) => void,
): { splits: ReadonlyMap<string, Batches.PriceSplit>; splitLine: (key: string) => void } {
  const [splits, setSplits] = useState<ReadonlyMap<string, Batches.PriceSplit>>(new Map())
  useEffect(() => {
    let live = true
    const sale = lines.filter((l) => l.qty > 0).map((l) => {
      const factor = l.units.find((u) => u.saleUnit === l.saleUnit)?.baseUnits ?? Quantity.fromUnits(1)
      return {
        lineId: l.key,
        productId: l.product.id,
        qty: Quantity.toBaseUnits(Quantity.fromTypedUnits(l.qty), factor),
        pick: l.batchPick ?? null,
      }
    })
    void priceSplitsOf(db, sale, businessDate())
      .then((found) => { if (live) setSplits(found) })
      .catch(() => { if (live) setSplits(new Map()) })
    return () => { live = false }
  }, [db, lines])

  /** "Split by price" on a line: see `splitByPrice`. */
  const splitLine = (key: string) => {
    const split = splits.get(key)
    if (!split) return
    const stamp = Date.now()
    patch((cart) => ({
      ...cart,
      error: null,
      lines: cart.lines.flatMap((l) => (l.key === key ? splitByPrice(l, split, (i) => `${l.product.id}-split-${stamp}-${i}`) : [l])),
    }))
  }
  return { splits, splitLine }
}

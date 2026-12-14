import { useEffect, useState } from 'react'
import { Money, Quantity, shelfPricesOf, type PriceOnShelf, type ProductListItem, type SqlDriver } from '@shopos/core'

/** What the list shows of a price: the MRP and rate, and how many are at it. */
export type Shown = Pick<PriceOnShelf, 'mrp' | 'rate' | 'balance'>

/**
 * Items the shelf holds at more than one price (070), for the item list.
 *
 * Without it the list shows the item's own MRP and one count -- "188 piece,
 * MRP ₹10" -- for 138 packs printed ₹10 and 50 printed ₹12 (till 1, 14 Dec).
 * Read again whenever the list is, so a sale or a delivery shows at once.
 */
export function useShelfPrices(db: SqlDriver, rows: readonly ProductListItem[]): ReadonlyMap<string, Shown[]> {
  const [prices, setPrices] = useState<ReadonlyMap<string, Shown[]>>(new Map())
  useEffect(() => {
    let live = true
    void shelfPricesOf(db).then((found) => { if (live) setPrices(found) }).catch(() => undefined)
    return () => { live = false }
  }, [db, rows])
  return prices
}

/** A price as a person reads it: "MRP ₹12.00", or "MRP ₹12.00, sold at ₹11.00" when the rate is not the MRP. */
export function priceName(p: Pick<PriceOnShelf, 'mrp' | 'rate'>): string {
  if (p.mrp === null) return Money.formatWithSymbol(p.rate)
  return p.rate === p.mrp ? `MRP ${Money.formatWithSymbol(p.mrp)}` : `MRP ${Money.formatWithSymbol(p.mrp)}, sold at ${Money.formatWithSymbol(p.rate)}`
}

const priceOf = (c: Shown) => Money.formatWithSymbol(c.mrp ?? c.rate)

/** Every MRP the item is on the shelf at, cheapest first. */
export function ShelfMrps({ choices }: { choices: Shown[] }) {
  return <span title="On the shelf at more than one price">{choices.map(priceOf).join(' · ')}</span>
}

/** How much of the stock is at each price, under the count. */
export function ShelfSplit({ choices }: { choices: Shown[] }) {
  return (
    <div className="src">
      {choices.map((c) => `${Quantity.formatQty(c.balance)} at ${priceOf(c)}`).join(' · ')}
    </div>
  )
}

/**
 * A row's shelf prices with its family's: the item's own, and each variant's,
 * labelled. A family row is all the list shows until it is opened, so a
 * variant on the shelf at two prices has to be said there too (Ball Pen,
 * black, till 1, 15 Dec).
 */
export function rowShelfPrices(
  prices: ReadonlyMap<string, Shown[]>,
  item: ProductListItem,
  variants: readonly ProductListItem[],
): { label: string | null; choices: Shown[] }[] {
  return [item, ...variants].flatMap((p) => {
    const choices = prices.get(p.id)
    return choices ? [{ label: p === item ? null : (p.variantLabel ?? p.name), choices }] : []
  })
}

/** Every MRP across a row's shelf prices and its own, cheapest first. */
export function RowMrps({ mrp, found }: { mrp: Money.Money | null; found: { choices: Shown[] }[] }) {
  const all = new Set<number>(mrp !== null ? [mrp] : [])
  for (const f of found) for (const c of f.choices) all.add(c.mrp ?? c.rate)
  return (
    <span title="On the shelf at more than one price">
      {[...all].sort((a, b) => a - b).map((m) => Money.formatWithSymbol(m as Money.Money)).join(' · ')}
    </span>
  )
}

/** How much is at each price, a line per variant that has more than one. */
export function RowSplit({ found }: { found: { label: string | null; choices: Shown[] }[] }) {
  return (
    <>
      {found.map((f) => (
        <div className="src" key={f.label ?? ''}>
          {f.label !== null && `${f.label}: `}
          {f.choices.map((c) => `${Quantity.formatQty(c.balance)} at ${priceOf(c)}`).join(' · ')}
        </div>
      ))}
    </>
  )
}

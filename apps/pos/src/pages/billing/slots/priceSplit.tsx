import { Money, Quantity } from '@shopos/core'
import type { LineSlot } from './types'

/**
 * A line that wants more than its own price holds while the shelf has the
 * item at another (070): 188 Ball Pens at ₹10 when 138 are at ₹10 and 50 are
 * printed ₹12. Said on the line, with the split one click away; Pay waits for
 * it, and `submitBill` refuses the bill as it stands.
 */
export const priceSplitSlot: LineSlot = {
  key: 'priceSplit',
  shows: ({ splits, line }) => splits?.has(line.key) === true,
  render: ({ line, splits, onSplit }) => {
    const split = splits!.get(line.key)!
    const unit = line.product.baseUnit
    const others = split.others
      .map((o) => `${Quantity.formatQty(o.balance)} at ${o.mrp !== null ? `MRP ${Money.formatWithSymbol(o.mrp)}` : Money.formatWithSymbol(o.rate)}`)
      .join(', ')
    return (
      <div className="src warn-note" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span>Only {Quantity.formatQty(split.available)} {unit} at this price; {others} {unit}</span>
        {onSplit && <button type="button" className="btn sm" onClick={() => onSplit(line.key)}>Split by price</button>}
      </div>
    )
  },
}

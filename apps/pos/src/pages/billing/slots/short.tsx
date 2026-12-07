import { Quantity } from '@shopos/core'
import type { LineSlot } from './types'

/* Said where the mistake is being made, not at the end. A cashier who learns
   at the payment screen has a queue waiting while they work out which line to
   change. */
export const shortSlot: LineSlot = {
  key: 'short',
  shows: ({ stockPolicy, short, line }) => stockPolicy !== 'allow' && short.has(line.product.id),
  render: ({ line }) => (
    <div className="src warn-note">
      Only {Quantity.formatQty(line.product.qtyOnHand)} {line.product.baseUnit} in stock
    </div>
  ),
}

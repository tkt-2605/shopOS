import { Quantity } from '@shopos/core'
import type { CartLine } from '../../../core/useBillTabs'
import { LineBatch } from '../LineBatch'
import type { LineSlot } from './types'

/** Which batch a line is sold from, for a shop that keeps batches and expiry dates. */
export const batchSlot: LineSlot = {
  key: 'batch',
  shows: ({ features, line }) => features.batchExpiry && line.qty > 0,
  render: ({ line, onEdit }) => (
    <LineBatch
      productId={line.product.id}
      baseQty={baseQtyOf(line)}
      pick={line.batchPick ?? null}
      onPick={(batchPick) => onEdit(line.key, (l) => ({ ...l, batchPick, batchMrp: null }))}
    />
  ),
}

/** The line in base units, as the batches hold it. */
function baseQtyOf(line: CartLine): Quantity.Qty {
  const factor = line.units.find((u) => u.saleUnit === line.saleUnit)?.baseUnits ?? Quantity.fromUnits(1)
  return Quantity.toBaseUnits(Quantity.fromTypedUnits(line.qty), factor)
}

import { Money, Pricing, type Batches, type Totals } from '@shopos/core'
import { useCore } from '../../core/CoreProvider'
import type { CartLine } from '../../core/useBillTabs'
import { Empty, Rupees } from '../../ui/components'
import { aboveMrp, mrpOf, type ShortLine } from './cart'
import { LineSlots } from './lineSlots'
import { useQtyGuard } from '../../ui/qtyBox'

/**
 * The lines of the bill on screen: unit, quantity and rate editable in place,
 * and a line the shelf cannot cover said on the line itself.
 */
export function CartTable({ lines, totals, short, splits, canOverridePrice, onEdit, onSplit, onRate, onRemove, onScanned, onQtyDone }: {
  lines: CartLine[]
  totals: Totals.ComputedTotals
  short: Map<string, ShortLine>
  /** Lines to split by price before Pay (`usePriceSplits`). */
  splits?: ReadonlyMap<string, Batches.PriceSplit>
  canOverridePrice: boolean
  onEdit: (key: string, change: (line: CartLine) => CartLine) => void
  onSplit?: (key: string) => void
  onRate: (key: string, value: string) => void
  onRemove: (key: string) => void
  /** A barcode scanned while the cursor was in a quantity box (`ui/qtyBox.ts`). */
  onScanned?: (code: string) => void
  /** Enter or Escape in a quantity box: back to the scan box. */
  onQtyDone?: () => void
}) {
  const { stockPolicy, features } = useCore()
  const qtyGuard = useQtyGuard()
  return (
      <div className="cart">
        <table>
          <thead>
            <tr>
              <th>Item</th>
              <th style={{ width: 100 }}>Unit</th>
              <th className="r" style={{ width: 96 }}>Qty</th>
              <th className="r" style={{ width: 96 }}>MRP</th>
              <th className="r" style={{ width: 110 }}>Rate</th>
              <th className="r" style={{ width: 110 }}>Amount</th>
              <th style={{ width: 40 }} />
            </tr>
          </thead>
          <tbody>
            {lines.map((line, i) => (
              <tr key={line.key}>
                <td>
                  <div>
                    {line.product.name}
                    {line.product.discountBlocked && (
                      <span className="badge" style={{ marginLeft: 7 }} title="Sold on too thin a margin to discount">
                        no discount
                      </span>
                    )}
                  </div>
                  <div className="src">{Pricing.describeSource(line.source)}</div>
                  <LineSlots line={line} features={features} stockPolicy={stockPolicy} short={short} onEdit={onEdit}
                    {...(splits ? { splits } : {})} {...(onSplit ? { onSplit } : {})} />
                </td>
                <td>
                  <select
                    className="select unit-select"
                    value={line.saleUnit}
                    onChange={(e) => onEdit(line.key, (l) => ({ ...l, saleUnit: e.target.value }))}
                  >
                    {line.units.map((u) => <option key={u.saleUnit} value={u.saleUnit}>{u.saleUnit}</option>)}
                  </select>
                </td>
                <td className="r">
                  {/* `step="any"` rather than a step against a fractional
                      `min`: a number input counts from its minimum, so min
                      0.0001 step 1 made the arrows produce 1.0001, 2.0001,
                      3.0001. Fractional quantities are still typed freely — a
                      shop sells 0.3 kg — the arrows just stop inventing them. */}
                  <input
                    className="qty-input num"
                    type="number" min="0" step="any"
                    value={line.qty}
                    onFocus={(e) => qtyGuard.focus(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      const did = qtyGuard.key(e.key, e.currentTarget.value)
                      if (did === null) return
                      e.preventDefault()
                      if (did.kind === 'scan') {
                        onEdit(line.key, (l) => ({ ...l, qty: Math.max(0, Number(did.restore) || 0) }))
                        onScanned?.(did.code)
                      } else onQtyDone?.()
                    }}
                    onChange={(e) => {
                      // A barcode scanned into this box leaves the quantity as it was. See `ui/qtyBox.ts`.
                      const typed = qtyGuard.next(e.target.value)
                      onEdit(line.key, (l) => ({ ...l, qty: Math.max(0, Number(typed) || 0) }))
                    }}
                  />
                </td>
                {/* The printed price on the packet, for the unit being sold. A rate above it is said in red: the law caps a sale at MRP. */}
                <td className="r num" style={{ color: aboveMrp(line) ? 'var(--danger)' : undefined }}
                  title={aboveMrp(line) ? 'The rate is above the MRP' : undefined}>
                  {mrpOf(line) === null ? '' : Money.format(mrpOf(line) as Money.Money)}
                </td>
                <td className="r">
                  {canOverridePrice || line.product.openPrice ? (
                    <input
                      key={`${line.key}-${line.rate}`}
                      className="qty-input num"
                      defaultValue={Money.format(line.rate as never)}
                      onBlur={(e) => onRate(line.key, e.target.value)}
                    />
                  ) : (
                    <span className="num" title="Changing a price needs permission">
                      {Money.format(line.rate as never)}
                    </span>
                  )}
                  {/* A wholesale rate is before tax, so the amount beside it is
                      more than rate times quantity. Said, so nobody thinks the
                      till added wrong. */}
                  {line.includesTax === false && (
                    <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>+ tax</div>
                  )}
                </td>
                <td className="r"><Rupees value={totals.lines[i]?.net ?? 0} /></td>
                <td>
                  <button
                    className="btn ghost sm"
                    aria-label="Remove"
                    onClick={() => onRemove(line.key)}
                  >
                    ✕
                  </button>
                </td>
              </tr>
            ))}
            {lines.length === 0 && (
              <tr><td colSpan={7}><Empty>Scan an item to start a bill</Empty></td></tr>
            )}
          </tbody>
        </table>
      </div>
  )
}


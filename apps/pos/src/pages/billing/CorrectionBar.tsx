import { businessDate } from '@shopos/core'
import type { Cart } from '../../core/billCarts'

/*
 * Over a cart that corrects an issued bill (`amendBill`): which bill, the date
 * the correction is issued on, and its notes. Everything else -- lines, rates,
 * discount, customer, how it is paid -- is the counter as usual.
 *
 * Said plainly what happens, because it is not an edit in place: the bill
 * stands as it is until this one is paid, and then it is cancelled and this
 * one issued with a number of its own, in one go.
 */
export function CorrectionBar({ amends, onChange }: {
  amends: NonNullable<Cart['amends']>
  onChange: (next: NonNullable<Cart['amends']>) => void
}) {
  return (
    <div className="correction-bar" role="region" aria-label={`Correcting ${amends.docNo}`}>
      <div>
        Correcting <strong className="num">{amends.docNo}</strong>. It stays as it is until this bill is
        paid; then it is cancelled and this one takes its place. Money already paid on it is set against this one.
      </div>
      <div className="correction-fields">
        <label>
          Date
          <input
            type="date"
            value={amends.postingDate}
            max={businessDate()}
            onChange={(e) => { if (e.target.value) onChange({ ...amends, postingDate: e.target.value }) }}
          />
        </label>
        <label style={{ flex: 1 }}>
          Notes
          <input
            value={amends.notes}
            placeholder="Printed on the bill"
            onChange={(e) => onChange({ ...amends, notes: e.target.value })}
          />
        </label>
      </div>
    </div>
  )
}

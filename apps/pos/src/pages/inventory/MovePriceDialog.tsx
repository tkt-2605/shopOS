import { useState } from 'react'
import { Money, Quantity, movePrice, type MovePriceResult, type PriceOnShelf, type PriceTarget } from '@shopos/core'
import { useDb, useUser } from '../../core/CoreProvider'
import { Field, Modal, Alert } from '../../ui/components'
import { retryBelowCost } from '../../ui/belowCost'
import type { Ask } from '../../ui/useConfirm'
import { priceName } from './ShelfPrices'

const NEW = 'new'

/**
 * Moves packs from one price on the shelf to another (`movePrice`): packs
 * found printed at another MRP, an MRP typed wrong at Stock In, or a price to
 * sell at the item's own from now on. How many on hand does not change.
 */
export function MovePriceDialog({ productId, name, unit, from, prices, ask, onDone, onClose }: {
  productId: string
  name: string
  unit: string
  from: PriceOnShelf
  prices: PriceOnShelf[]
  ask: Ask
  onDone: (message: string) => void
  onClose: () => void
}) {
  const db = useDb()
  const user = useUser()
  const targets = prices.filter((p) => p.pick !== from.pick)
  const [qtyText, setQtyText] = useState(Quantity.formatQty(from.balance))
  const [to, setTo] = useState(targets[0]?.pick ?? NEW)
  const [mrp, setMrp] = useState('')
  const [rate, setRate] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function move() {
    const qty = Quantity.parseQty(qtyText)
    if (qty === null || qty <= 0) return setProblem('Say how many to move.')
    let target: PriceTarget
    let toName: string
    if (to === NEW) {
      const m = Money.parseMoney(mrp)
      if (m === null || m <= 0) return setProblem('Give the MRP printed on these packs.')
      const r = rate.trim() === '' ? null : Money.parseMoney(rate)
      if (rate.trim() !== '' && (r === null || r <= 0)) return setProblem('The selling rate is not an amount.')
      target = { mrp: m, rate: r }
      toName = r === null ? `MRP ${Money.formatWithSymbol(m)}` : priceName({ mrp: m, rate: r })
    } else {
      target = { pick: to }
      toName = priceName(targets.find((t) => t.pick === to)!)
    }
    setBusy(true)
    try {
      const done = await retryBelowCost(
        (allowBelowCost) => movePrice(db, { actorId: user.id }, { productId, from: from.pick, to: target, qty, allowBelowCost }),
        ask, setProblem,
      )
      if (done === null) return
      if (!done.ok) return setProblem(moveMessage(done, unit))
      onDone(`${Quantity.formatQty(qty)} ${unit} of ${name} moved from ${priceName(from)} to ${toName}.`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={`Move ${name} to another price`} onClose={onClose}
      footer={<>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void move()}>Move</button>
      </>}>
      <div style={{ fontSize: 12.5, color: 'var(--ink-3)', marginBottom: 10 }}>
        From {priceName(from)}, which has {Quantity.formatQty(from.balance)} {unit}. The stock on hand stays the same:
        only the price these packs are sold at changes.
      </div>
      {problem && <Alert kind="bad">{problem}</Alert>}
      <Field label={`How many (${unit})`}>
        <input className="input num" aria-label="How many" inputMode="decimal" value={qtyText} onChange={(e) => setQtyText(e.target.value)} />
      </Field>
      <Field label="To">
        <select className="input" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)}>
          {targets.map((t) => <option key={t.pick} value={t.pick}>{priceName(t)}{t.itemPrice ? ' (the item’s own price)' : ''}</option>)}
          <option value={NEW}>A new MRP…</option>
        </select>
      </Field>
      {to === NEW && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <Field label="MRP printed on them">
            <input className="input num" aria-label="MRP" inputMode="decimal" placeholder="0.00" value={mrp} onChange={(e) => setMrp(e.target.value)} />
          </Field>
          <Field label="Sell at" hint="Empty is the item’s rate, or the MRP when that is lower.">
            <input className="input num" aria-label="Sell at" inputMode="decimal" placeholder="0.00" value={rate} onChange={(e) => setRate(e.target.value)} />
          </Field>
        </div>
      )}
    </Modal>
  )
}

export function moveMessage(result: Extract<MovePriceResult, { ok: false }>, unit: string): string {
  switch (result.code) {
    case 'MORE_THAN_HELD': return `That is more than the ${Quantity.formatQty(result.held)} ${unit} at this price.`
    case 'ZERO_QTY': return 'Say how many to move.'
    case 'SAME_PRICE': return 'That is the price they are already at.'
    case 'NO_MRP': return 'Give the MRP printed on these packs.'
    case 'ABOVE_MRP': return `The selling rate cannot be above the MRP of ${Money.formatWithSymbol(result.mrp)}.`
    case 'UNKNOWN_PRICE': return 'That price is no longer on the shelf. Close this and look again.'
    case 'BELOW_COST': return 'That rate is below what these cost.'
  }
}

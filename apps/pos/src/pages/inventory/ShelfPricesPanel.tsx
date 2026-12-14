import { useCallback, useEffect, useState } from 'react'
import {
  Money, Permissions, Quantity, priceMoves, setPriceRate, shelfPricesFor,
  type PriceMove, type PriceOnShelf, type SetPriceRateResult,
} from '@shopos/core'
import { useDb, useUser } from '../../core/CoreProvider'
import { useShopChanged } from '../../core/useShopChanged'
import { Alert, Rupees } from '../../ui/components'
import { retryBelowCost } from '../../ui/belowCost'
import type { Ask } from '../../ui/useConfirm'
import { MovePriceDialog } from './MovePriceDialog'
import { priceName } from './ShelfPrices'

/** One item whose prices the panel lists: the item itself, or each of its variants. */
export interface PricedThing {
  id: string
  /** The variant's label; null for the item itself. */
  label: string | null
  name: string
  baseUnit: string
}

/**
 * "Prices on the shelf" on the item page's Stock tab (070): every price the
 * item's stock is at, how many at each, the rate of each to change, and
 * packs to move between them. One table per variant for an item that has
 * them, since each variant keeps its own stock.
 */
export function ShelfPricesPanel({ things, ask, onChanged }: {
  things: PricedThing[]
  ask: Ask
  /** Something the page's header shows has moved. */
  onChanged: () => void
}) {
  const [notice, setNotice] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null)
  return (
    <div style={{ marginTop: 14, paddingTop: 13, borderTop: '1px solid var(--rule-soft)' }}>
      <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 3 }}>Prices on the shelf</div>
      <div style={{ fontSize: 12, color: 'var(--ink-3)', marginBottom: 9 }}>
        A delivery printed at a new MRP is kept at its own price until it sells out, and the counter asks which
        pack is in the customer’s hand. Change what a price sells at here, or move packs to the price they really
        carry. The item’s own price is set on the Price &amp; tax tab.
      </div>
      {notice && <Alert kind={notice.kind}>{notice.text}</Alert>}
      {things.map((t) => (
        <PricesOf key={t.id} thing={t} titled={things.length > 1 || t.label !== null} ask={ask}
          say={(text, kind = 'ok') => setNotice({ text, kind })} onChanged={onChanged} />
      ))}
    </div>
  )
}

function PricesOf({ thing, titled, ask, say, onChanged }: {
  thing: PricedThing
  titled: boolean
  ask: Ask
  say: (text: string, kind?: 'ok' | 'bad') => void
  onChanged: () => void
}) {
  const db = useDb()
  const user = useUser()
  const canRate = Permissions.can(user.permissions, 'product', 'write')
  const canMove = Permissions.can(user.permissions, 'stock_entry', 'submit')
  const [prices, setPrices] = useState<PriceOnShelf[] | null>(null)
  const [moves, setMoves] = useState<PriceMove[]>([])
  const [moving, setMoving] = useState<PriceOnShelf | null>(null)

  const load = useCallback(async () => {
    const [p, m] = await Promise.all([shelfPricesFor(db, thing.id), priceMoves(db, thing.id, 5)])
    setPrices(p)
    setMoves(m)
  }, [db, thing.id])
  useEffect(() => { void load().catch(() => undefined) }, [load])
  useShopChanged(load)

  const changed = async (message: string) => {
    say(message)
    await load()
    onChanged()
  }

  async function rate(p: PriceOnShelf, text: string) {
    const rate = Money.parseMoney(text)
    if (rate === null || rate === p.rate) return
    const done = await retryBelowCost(
      (allowBelowCost) => setPriceRate(db, { actorId: user.id }, { productId: thing.id, pick: p.pick, rate, allowBelowCost }),
      ask, (m) => say(m, 'bad'),
    )
    if (done === null) return void load()
    if (!done.ok) {
      say(rateMessage(done), 'bad')
      return void load()
    }
    await changed(`${thing.name} at MRP ${Money.formatWithSymbol(p.mrp ?? p.rate)} now sells at ${Money.formatWithSymbol(rate)}.`)
  }

  if (prices === null) return null
  return (
    <div style={{ marginBottom: 12 }}>
      {titled && <div style={{ fontSize: 12.5, fontWeight: 600, margin: '6px 0' }}>{thing.label ?? thing.name}</div>}
      <table>
        <thead>
          <tr>
            <th className="r" style={{ width: 110 }}>MRP</th><th className="r" style={{ width: 130 }}>Sells at</th>
            <th className="r" style={{ width: 120 }}>In stock</th><th>Since</th><th style={{ width: 90 }} />
          </tr>
        </thead>
        <tbody>
          {prices.map((p) => (
            <tr key={p.pick}>
              <td className="r num">{p.mrp !== null ? <Rupees value={p.mrp} /> : '—'}</td>
              <td className="r">
                {!p.itemPrice && canRate ? (
                  <input key={`${p.pick}:${p.rate}`} className="input num" style={{ maxWidth: 100, textAlign: 'right' }}
                    aria-label={`Rate at MRP ${p.mrp ?? ''}`} defaultValue={Money.format(p.rate)}
                    onBlur={(e) => void rate(p, e.target.value)} />
                ) : <Rupees value={p.rate} />}
              </td>
              <td className="r num">{Quantity.formatQty(p.balance)} {thing.baseUnit}</td>
              <td className="src">{p.itemPrice ? 'the item’s own price' : p.since ? new Date(p.since).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : ''}</td>
              <td className="r">
                {canMove && p.balance > 0 && (
                  <button type="button" className="btn sm" onClick={() => setMoving(p)}>Move…</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {moves.length > 0 && (
        <div className="src" style={{ marginTop: 6 }}>
          {moves.map((m, i) => (
            <div key={i}>
              {new Date(m.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
              {m.by ? `, ${m.by}` : ''}: {Quantity.formatQty(m.qty)} moved from {m.from ? priceName(m.from) : 'the item’s own price'} to {m.to ? priceName(m.to) : 'the item’s own price'}
            </div>
          ))}
        </div>
      )}
      {moving && (
        <MovePriceDialog productId={thing.id} name={thing.name} unit={thing.baseUnit} from={moving} prices={prices} ask={ask}
          onClose={() => setMoving(null)}
          onDone={(message) => { setMoving(null); void changed(message) }} />
      )}
    </div>
  )
}

export function rateMessage(result: Extract<SetPriceRateResult, { ok: false }>): string {
  switch (result.code) {
    case 'ABOVE_MRP': return `A price cannot sell above its MRP of ${Money.formatWithSymbol(result.mrp)}. Nothing was changed.`
    case 'BAD_RATE': return 'That rate is not an amount. Nothing was changed.'
    case 'ITEM_PRICE': return 'The item’s own price is set on the Price & tax tab.'
    case 'SAME_PRICE': return 'That is already its rate.'
    case 'UNKNOWN_PRICE': return 'That price is no longer on the shelf.'
    case 'BELOW_COST': return 'That rate is below what these cost.'
  }
}

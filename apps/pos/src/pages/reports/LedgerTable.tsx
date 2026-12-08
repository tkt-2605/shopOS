import { useEffect, useState } from 'react'
import { Ledger, Money, ledgerParties, listSuppliers, searchCustomers, type GeneralLedger, type SqlDriver } from '@shopos/core'
import { Empty, Rupees } from '../../ui/components'

/**
 * What the ledger tab is narrowed to. Everything, to begin with; the
 * customers' account is every credit sale and every payment against it, and
 * one customer on top of that is their khata.
 */
export interface LedgerView {
  account: Ledger.AccountKey | ''
  /** `customer:<id>` or `supplier:<id>`, or empty for everybody. */
  party: string
}

export const EVERYTHING: LedgerView = { account: '', party: '' }

export function ledgerFilter(view: LedgerView): {
  account: Ledger.AccountKey | null
  party: { type: 'customer' | 'supplier'; id: string } | null
} {
  const [type, id] = view.party.split(':')
  return {
    account: view.account || null,
    party: (type === 'customer' || type === 'supplier') && id ? { type, id } : null,
  }
}

/** A ledger runs across months and years, so its dates carry the year. */
export function ledgerDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00`)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
}

/** A balance read the way a ledger is: Dr when debits lead, Cr when credits do. */
export function drCr(amount: number): string {
  if (amount === 0) return Money.format(0 as Money.Money)
  return `${Money.format(Math.abs(amount) as Money.Money)} ${amount > 0 ? 'Dr' : 'Cr'}`
}

/** A customer or supplier the filter can name, and how many entries the books hold for them. */
export interface Party { key: string; name: string; entries: number }

/** Every customer and supplier, with what the books hold for each. */
export function useParties(db: SqlDriver): Party[] {
  const [parties, setParties] = useState<Party[]>([])
  useEffect(() => {
    let live = true
    void Promise.all([searchCustomers(db, '', 1000), listSuppliers(db, true), ledgerParties(db)])
      .then(([customers, suppliers, counts]) => {
        if (!live) return
        const party = (key: string, name: string) => ({ key, name, entries: counts.get(key) ?? 0 })
        setParties([
          ...customers.map((c) => party(`customer:${c.id}`, `${c.name} · customer`)),
          ...suppliers.map((s) => party(`supplier:${s.id}`, `${s.name} · supplier`)),
        ].sort((a, b) => a.name.localeCompare(b.name)))
      })
    return () => { live = false }
  }, [db])
  return parties
}

export function LedgerFilters({ view, parties, onChange }: {
  view: LedgerView
  parties: readonly Party[]
  onChange: (view: LedgerView) => void
}) {
  /* Those the books name first: a customer who always paid at the counter has
     no entries here, and picking one looked like a filter that did not work. */
  const named = parties.filter((p) => p.entries > 0)
  const unnamed = parties.filter((p) => p.entries === 0)

  const accounts = Object.entries(Ledger.ACCOUNTS) as [Ledger.AccountKey, { name: string }][]
  return (
    <div className="filter-bar">
      <select
        className="select" style={{ width: 240 }} aria-label="Book" value={view.account}
        onChange={(e) => onChange({ ...view, account: e.target.value as LedgerView['account'] })}
      >
        <option value="">Every book</option>
        {accounts.map(([key, a]) => <option key={key} value={key}>{a.name}</option>)}
      </select>
      <select
        className="select" style={{ width: 260 }} aria-label="Customer or supplier" value={view.party}
        onChange={(e) => onChange({ ...view, party: e.target.value })}
      >
        <option value="">Every customer and supplier</option>
        {named.length > 0 && (
          <optgroup label="With a running account">
            {named.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
          </optgroup>
        )}
        {unnamed.length > 0 && (
          <optgroup label="No account entries (paid at the counter)">
            {unnamed.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
          </optgroup>
        )}
      </select>
      <button className="btn sm" onClick={() => onChange({ account: 'debtors', party: '' })}>
        All khata
      </button>
      {(view.account || view.party) && <button className="btn ghost sm" onClick={() => onChange(EVERYTHING)}>Clear</button>}
    </div>
  )
}

export function LedgerTable({ ledger }: { ledger: GeneralLedger }) {
  if (ledger.rows.length === 0 && ledger.opening === 0) return <Empty>Nothing was posted in this range</Empty>
  return (
    <table>
      <thead>
        <tr>
          <th>Date</th><th>Document</th><th>Book</th><th>Customer or supplier</th>
          <th className="r">Debit</th><th className="r">Credit</th><th className="r">Balance</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td colSpan={6} className="src">Brought forward</td>
          <td className="r num">{drCr(ledger.opening)}</td>
        </tr>
        {ledger.rows.map((r) => (
          <tr key={r.id}>
            <td className="num">{ledgerDate(r.postingDate)}</td>
            <td>
              {r.voucherLabel}
              {r.docNo && <span className="num"> {r.docNo}</span>}
              {r.isReversal && <span className="badge" style={{ marginLeft: 6 }}>cancelled</span>}
            </td>
            <td>{r.accountName}</td>
            <td>{r.partyName ?? ''}</td>
            <td className="r">{r.debit > 0 ? <Rupees value={r.debit} /> : ''}</td>
            <td className="r">{r.credit > 0 ? <Rupees value={r.credit} /> : ''}</td>
            <td className="r num">{drCr(r.balance)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th colSpan={4}>
            {ledger.truncated ? `Showing the first ${ledger.rows.length} entries — narrow the range to see the rest. Totals count them all.` : 'Total'}
          </th>
          <th className="r"><Rupees value={ledger.debit} /></th>
          <th className="r"><Rupees value={ledger.credit} /></th>
          <th className="r num">{drCr(ledger.closing)}</th>
        </tr>
      </tfoot>
    </table>
  )
}

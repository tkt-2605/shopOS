import { useEffect, useState } from 'react'
import { Ledger, Money, listSuppliers, namesWalkIn, searchCustomers, type GeneralLedger, type SqlDriver } from '@shopos/core'
import { Empty, Field, Rupees } from '../../ui/components'

/**
 * What the ledger tab is showing: the whole books, perhaps one book of them,
 * or one person's account.
 */
export interface LedgerView {
  account: Ledger.AccountKey | ''
  /** `customer:<id>`, `supplier:<id>`, `walkin`, or empty for the whole books. */
  party: string
  /** The person's name, for the heading of a saved copy. */
  name?: string
}

export const EVERYTHING: LedgerView = { account: '', party: '' }
export const WALK_IN = 'walkin'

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

/** A customer or supplier the ledger can be opened on. */
export interface Party { key: string; name: string; type: 'customer' | 'supplier' }

/**
 * Every customer and supplier. The shop's "Walk-in" record is left out: it has
 * an entry of its own, which also gathers the bills that name nobody.
 */
export function useParties(db: SqlDriver): Party[] {
  const [parties, setParties] = useState<Party[]>([])
  useEffect(() => {
    let live = true
    void Promise.all([searchCustomers(db, '', 1000), listSuppliers(db, true)])
      .then(([customers, suppliers]) => {
        if (!live) return
        const byName = (a: Party, b: Party) => a.name.localeCompare(b.name)
        setParties([
          ...customers.filter((c) => !namesWalkIn(c.name))
            .map((c): Party => ({ key: `customer:${c.id}`, name: c.name, type: 'customer' })).sort(byName),
          ...suppliers.map((s): Party => ({ key: `supplier:${s.id}`, name: s.name, type: 'supplier' })).sort(byName),
        ])
      })
    return () => { live = false }
  }, [db])
  return parties
}

/** One line under the pickers saying what the table below is. */
function whatThisIs(view: LedgerView): string {
  if (view.party === WALK_IN) return 'Bills that name no customer, and returns against them.'
  if (view.party.startsWith('customer:')) return 'Every bill, payment and return. The balance is what they owe after each.'
  if (view.party.startsWith('supplier:')) return 'What was bought from them on credit, and what was paid to them.'
  if (view.account === 'debtors') return 'Every credit sale and every payment against one.'
  return 'Every entry in the books for this range.'
}

export function LedgerFilters({ view, parties, onChange }: {
  view: LedgerView
  parties: readonly Party[]
  onChange: (view: LedgerView) => void
}) {
  const customers = parties.filter((p) => p.type === 'customer')
  const suppliers = parties.filter((p) => p.type === 'supplier')
  const accounts = Object.entries(Ledger.ACCOUNTS) as [Ledger.AccountKey, { name: string }][]

  function pick(key: string) {
    const name = key === WALK_IN ? 'Walk-in' : parties.find((p) => p.key === key)?.name
    // A person's account is one account already, so the book is let go.
    onChange(key ? { account: '', party: key, ...(name ? { name } : {}) } : { ...EVERYTHING, account: view.account })
  }

  return (
    <div style={{ marginBottom: 10 }}>
      <div className="filter-bar">
        <Field label="Whose">
          <select className="select" style={{ width: 280 }} aria-label="Whose" value={view.party}
            onChange={(e) => pick(e.target.value)}>
            <option value="">The whole books</option>
            <option value={WALK_IN}>Walk-in (no customer named)</option>
            {customers.length > 0 && (
              <optgroup label="Customers">
                {customers.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
              </optgroup>
            )}
            {suppliers.length > 0 && (
              <optgroup label="Suppliers">
                {suppliers.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
              </optgroup>
            )}
          </select>
        </Field>
        {!view.party && (
          <Field label="Book">
            <select className="select" style={{ width: 220 }} aria-label="Book" value={view.account}
              onChange={(e) => onChange({ ...view, account: e.target.value as LedgerView['account'] })}>
              <option value="">Every book</option>
              {accounts.map(([key, a]) => <option key={key} value={key}>{a.name}</option>)}
            </select>
          </Field>
        )}
      </div>
      <div className="src" style={{ marginTop: 6 }}>{whatThisIs(view)}</div>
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

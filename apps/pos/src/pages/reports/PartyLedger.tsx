import { Money, type GeneralLedger, type WalkInSales } from '@shopos/core'
import { LedgerTable, ledgerDate } from './LedgerTable'
import { StatementView } from '../credit/StatementView'
import { Empty, Rupees } from '../../ui/components'
import type { PartyData } from './tableFor'

/**
 * The ledger tab, for whoever is picked.
 *
 * A customer is shown their statement and nothing else: every bill however it
 * was paid, with what they owed after each. The books' own entries for them
 * name only what went through their khata, so a customer who always paid cash
 * looked like a filter that did not work. Walk-in is the bills that name
 * nobody, which the books never name either. A supplier, and the whole books,
 * are the entries as the books hold them.
 */
export function PartyLedger({ party, ledger, range }: {
  party: PartyData | null
  ledger: GeneralLedger
  range: { from: string; to: string }
}) {
  if (party?.type === 'customer') return <StatementView statement={party.statement} from={range.from} to={range.to} />
  if (party?.type === 'walkin') return <WalkInTable sales={party.sales} />
  return <LedgerTable ledger={ledger} />
}

function WalkInTable({ sales }: { sales: WalkInSales }) {
  if (sales.lines.length === 0) return <Empty>No walk-in bills in this range</Empty>
  return (
    <table>
      <thead>
        <tr><th>Date</th><th>Document</th><th>Paid by</th><th className="r">Sold</th><th className="r">Returned</th></tr>
      </thead>
      <tbody>
        {sales.lines.map((l) => (
          <tr key={`${l.kind}-${l.id}`}>
            <td className="num">{ledgerDate(l.postingDate)}</td>
            <td>{l.kind === 'bill' ? 'Bill' : 'Return'} <span className="num">{l.docNo}</span></td>
            <td>{l.paidBy}</td>
            <td className="r">{l.kind === 'bill' ? <Rupees value={l.amount} /> : ''}</td>
            <td className="r">{l.kind === 'return' ? <Rupees value={l.amount} /> : ''}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th colSpan={3}>{sales.bills === 1 ? '1 bill' : `${sales.bills} bills`}, {Money.formatWithSymbol((sales.sold - sales.returned) as Money.Money)} after returns</th>
          <th className="r"><Rupees value={sales.sold} /></th>
          <th className="r"><Rupees value={sales.returned} /></th>
        </tr>
      </tfoot>
    </table>
  )
}

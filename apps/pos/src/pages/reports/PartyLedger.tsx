import { useEffect, useState } from 'react'
import { customerAccount, paidAtCounter, type CustomerAccount, type GeneralLedger, type SqlDriver } from '@shopos/core'
import { LedgerTable, ledgerFilter, type LedgerView, type Party } from './LedgerTable'
import { StatementView } from '../credit/StatementView'
import { printStatement } from '../../core/print'
import { statementPdf } from '../../core/pdf'
import { Alert } from '../../ui/components'

/**
 * The ledger tab, said in words.
 *
 * Picking a customer narrows the books to the entries that name them, and the
 * books name a customer only for what went through their account: credit taken
 * and paid against. A bill paid at the counter is cash against sales and names
 * nobody, so a customer who always paid showed an empty table, which read as a
 * filter that did not work. So the page says what it is showing and what it is
 * not, and offers the customer's whole statement -- every bill, however paid --
 * beside the khata entries.
 */
export function PartyLedger({ db, view, parties, range, ledger }: {
  db: SqlDriver
  view: LedgerView
  parties: readonly Party[]
  range: { from: string; to: string }
  ledger: GeneralLedger
}) {
  const { party } = ledgerFilter(view)
  const customerId = party?.type === 'customer' ? party.id : null
  const name = parties.find((p) => p.key === view.party)?.name.replace(/ · (customer|supplier)$/, '') ?? ''
  const [show, setShow] = useState<'khata' | 'statement'>('khata')
  const [counter, setCounter] = useState(0)
  const [statement, setStatement] = useState<CustomerAccount | null>(null)
  const [note, setNote] = useState<{ kind: 'ok' | 'bad'; text: string } | null>(null)

  useEffect(() => {
    setNote(null)
    if (!customerId) { setCounter(0); setStatement(null); return }
    let live = true
    void Promise.all([paidAtCounter(db, customerId, range), customerAccount(db, customerId, range)])
      .then(([n, s]) => { if (live) { setCounter(n); setStatement(s) } })
    return () => { live = false }
  }, [db, customerId, range.from, range.to, ledger])

  if (!party) return <LedgerTable ledger={ledger} />

  if (party.type === 'supplier') {
    return <>
      <div className="src" style={{ margin: '4px 0 8px' }}>
        {name}'s account: what was bought from them on credit and what was paid to them.
      </div>
      <LedgerTable ledger={ledger} />
    </>
  }

  const counterWords = counter === 1 ? '1 bill paid in full at the counter' : `${counter} bills paid in full at the counter`
  async function print() {
    const r = await printStatement(db, customerId!, range)
    setNote(r.ok ? null : { kind: 'bad', text: r.message })
  }
  async function pdf() {
    const r = await statementPdf(db, customerId!, range)
    setNote(r.ok ? { kind: 'ok', text: `Statement saved to ${r.path}` } : { kind: 'bad', text: r.message })
  }

  return <>
    <div className="segment" style={{ margin: '4px 0 8px' }}>
      <button type="button" aria-pressed={show === 'khata'} onClick={() => setShow('khata')}>Khata entries</button>
      <button type="button" aria-pressed={show === 'statement'} onClick={() => setShow('statement')}>Full statement</button>
    </div>
    {note && <Alert kind={note.kind}>{note.text}</Alert>}
    {show === 'khata' ? <>
      <div className="src" style={{ marginBottom: 8 }}>
        {name}'s khata: what was put on credit and what was paid against it.
        {counter > 0 && <> {counterWords} in this range {counter === 1 ? 'is' : 'are'} not here, because nothing was owed. <button type="button" className="btn ghost sm" onClick={() => setShow('statement')}>See the full statement</button></>}
      </div>
      {ledger.rows.length === 0 && ledger.opening === 0
        ? <div className="src">{name} has no khata entries in this range{counter > 0 ? `, only ${counterWords}` : ''}.</div>
        : <LedgerTable ledger={ledger} />}
    </> : <>
      <div className="src" style={{ marginBottom: 8, display: 'flex', gap: 8, alignItems: 'center' }}>
        <span style={{ flex: 1 }}>Every bill to {name}, however it was paid, with payments, returns and what was owed after each.</span>
        <button type="button" className="btn sm" onClick={() => void print()}>Print statement</button>
        <button type="button" className="btn sm" onClick={() => void pdf()}>Statement as PDF</button>
      </div>
      {statement && <StatementView statement={statement} from={range.from} to={range.to} />}
    </>}
  </>
}

import {
  Reports as R, listSessions, profitAndLoss, balanceSheet, ledgerChecks, generalLedger,
  customerAccount, walkInSales,
  type DateRange, type SqlDriver,
} from '@shopos/core'
import type { Data, PartyData } from './tableFor'
import { rupeeCell } from './tableFor'
import { WALK_IN, ledgerFilter, type LedgerView } from './LedgerTable'

/**
 * Every report for a range, in one place.
 *
 * The Reports page and the pack that is emailed are built from this, so the
 * figures in an inbox cannot disagree with the ones on the screen.
 */
export async function loadReportData(db: SqlDriver, range: DateRange, ledgerView: LedgerView): Promise<Data> {
  const [summary, days, products, margin, marginRows, tax, tenders, staff, sessions, pl, bs, checks, ledger, party] = await Promise.all([
    R.salesSummary(db, range),
    R.salesByDay(db, range),
    R.topProducts(db, range, 25),
    R.grossMargin(db, range),
    R.marginByProduct(db, range, 25),
    R.taxByRate(db, range),
    R.paymentMix(db, range),
    R.salesByStaff(db, range),
    listSessions(db, range),
    profitAndLoss(db, range),
    balanceSheet(db, range.to),
    ledgerChecks(db),
    // The whole shop's books whatever counter is chosen, as on the books tab.
    generalLedger(db, { from: range.from, to: range.to, ...ledgerFilter(ledgerView) }),
    partyData(db, range, ledgerView),
  ])
  return { summary, days, products, margin, marginRows, tax, tenders, staff, sessions, pl, bs, checks, ledger, party }
}

/** A customer's statement, or the walk-in bills, when the ledger tab is opened on one. */
async function partyData(db: SqlDriver, range: DateRange, view: LedgerView): Promise<PartyData | null> {
  if (view.party === WALK_IN) return { type: 'walkin', sales: await walkInSales(db, range) }
  const { party } = ledgerFilter(view)
  if (party?.type !== 'customer') return null
  return { type: 'customer', name: view.name ?? '', statement: await customerAccount(db, party.id, range) }
}

/**
 * The GST detail a CA files from: one row per bill line, with the kind of
 * document and, for a credit note, the invoice it is raised against (GSTR-1
 * table 9B).
 */
export function gstDetailCsv(lines: Awaited<ReturnType<typeof R.gstLines>>): string {
  return R.toCsv(
    ['Document', 'Type', 'Against', 'Date', 'Customer', 'GSTIN', 'Place of supply',
      'Rate %', 'Taxable', 'CGST', 'SGST', 'IGST', 'Cess', 'Total'],
    lines.map((l) => [
      l.docNo, l.kind === 'credit_note' ? 'Credit note' : 'Invoice', l.againstDocNo ?? '',
      l.postingDate, l.customerName, l.gstin, l.placeOfSupply, l.rateBp / 100,
      rupeeCell(l.taxable), rupeeCell(l.cgst), rupeeCell(l.sgst), rupeeCell(l.igst), rupeeCell(l.cess),
      rupeeCell(l.total),
    ]),
  )
}

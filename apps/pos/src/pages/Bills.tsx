import { useCallback, useEffect, useState } from 'react'
import {
  Quantity, Permissions, listBills, countBills, loadBillDetail, cancelBill, amendBill, listReturns,
  cancelReturn, periodClosedMessage, type BillListItem, type BillDetail, type ReturnListItem, type BillStatusFilter,
} from '@shopos/core'
import { useCore, useUser } from '../core/CoreProvider'
import { goTo } from '../core/nav'
import {
  Modal, Empty, Alert, Rupees, DocStatusBadge, DateRangePicker, rangePreset, type Range,
} from '../ui/components'
import { printBill } from '../core/print'
import { printBillSheet, printCreditNoteSheet, previewBillSheet } from '../core/printHtml'
import { SheetPreview } from '../ui/SheetPreview'
import { ReturnSheet } from '../ui/ReturnSheet'
import { usePickList } from '../ui/PickList'
import { useConfirm } from '../ui/useConfirm'
import { requestRepeat } from '../core/repeat'
import { useShopChanged } from '../core/useShopChanged'
import { countAttachments } from '@shopos/core'
import { BillBody } from './bills/BillBody'
import { correctionMessage, isCorrectionRefusal, NOT_ARRIVED_MESSAGE } from './billing/submitMessage'

/** A page of bills. Enough to scroll, few enough that the query stays quick. */
const PAGE = 50

const STATUSES: { id: BillStatusFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'live', label: 'Live' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'returned', label: 'Returned' },
  { id: 'credit', label: 'On credit' },
]

export default function Bills() {
  const { db, registerId } = useCore()
  const [confirmUi, ask] = useConfirm()
  const user = useUser()
  const [bills, setBills] = useState<BillListItem[]>([])
  const [total, setTotal] = useState(0)
  const [open, setOpen] = useState<BillDetail | null>(null)
  const [error, setError] = useState<string | null>(null)

  /* A month, not everything. A shop three years in has tens of thousands of
     bills and the answer to "where is that bill" is almost always recent. */
  const [range, setRange] = useState<Range>(() => rangePreset('month'))
  const [status, setStatus] = useState<BillStatusFilter>('all')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)

  const canCancel = Permissions.can(user.permissions, 'bill', 'cancel')
  // Evidence is not the document: a cancelled bill can still gain the
  // photograph that explains why it was cancelled.
  const canAttach = Permissions.can(user.permissions, 'bill', 'write')
  const canReturn = Permissions.can(user.permissions, 'sales_return', 'create')
    && Permissions.can(user.permissions, 'sales_return', 'submit')
  const canUnreturn = Permissions.can(user.permissions, 'sales_return', 'cancel')
  const canSell = Permissions.can(user.permissions, 'bill', 'create')
  // Editing an issued bill, its date included: the administrator's (`billing/correct.ts`).
  const canEdit = Permissions.can(user.permissions, 'bill', 'amend')
  const [photos, setPhotos] = useState<Map<string, number>>(new Map())
  const [returning, setReturning] = useState(false)
  const [returns, setReturns] = useState<ReturnListItem[]>([])
  const [note, setNote] = useState<string | null>(null)
  /** The A4 page, while somebody is looking at it. */
  const [sheet, setSheet] = useState<{ html: string; docNo: string } | null>(null)
  /* The return just taken, so the credit note can be offered where the person
     already is rather than left to be found again in a list. Cleared with the
     notice it sits beside. */
  const [creditNoteFor, setCreditNoteFor] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setError(null)
    try {
      const where = {
        from: range.from, to: range.to, status,
        ...(search.trim() ? { search: search.trim() } : {}),
      }
      const rows = await listBills(db, { ...where, limit: PAGE, offset: page * PAGE })
      setBills(rows)
      setTotal(await countBills(db, where))
      // One query for the page rather than one per row, and only to answer a
      // question the list cannot otherwise answer: is there a photograph on this
      // bill, without opening every one of them.
      setPhotos(await countAttachments(db, 'bill', rows.map((b) => b.id)))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The bills could not be listed.')
    }
  }, [db, range.from, range.to, status, search, page])

  useEffect(() => { void refresh() }, [refresh])
  // And again whenever the other till sends something this list shows.
  useShopChanged(refresh)

  /* Changing what is being looked for puts you back at the first page. Staying
     on page four of a filter that now has one page shows an empty screen and no
     reason for it. */
  useEffect(() => { setPage(0) }, [range.from, range.to, status, search])

  useEffect(() => {
    if (!open) { setReturns([]); return }
    void listReturns(db, open.id).then(setReturns)
  }, [db, open])

  /**
   * The same again.
   *
   * Quantities and the customer carry over; the price does not. Every line is
   * re-priced at today's rates on the counter, so a bill from March cannot walk
   * back in at March's prices.
   */
  function sellAgain(bill: BillDetail) {
    requestRepeat({
      docNo: bill.docNo,
      customerId: bill.customerId ?? null,
      lines: bill.items.map((i) => ({
        productId: i.productId,
        saleUnit: i.saleUnit,
        qty: Quantity.toUnits(i.qty),
      })),
    })
    setOpen(null)
  }

  /**
   * Editing a bill: a correction opened at the counter with the same items,
   * prices, discount, customer, notes and date, to change any of them.
   *
   * Worded as what it is. Under GST an invoice cannot be edited: the bill
   * stands until the correction is paid, and is then cancelled, keeping its
   * number, while the correction is issued with a number of its own. A
   * shopkeeper who thinks they are editing in place is a shopkeeper about to
   * be surprised by their own return, so the confirmation says so.
   */
  async function amend(bill: BillDetail) {
    const live = bill.docstatus === 1
    if (!(await ask(
      live
        ? `Edit ${bill.docNo}? It opens at the counter with the same items, prices, customer and date, to change anything. `
          + `${bill.docNo} stays as it is until you take payment for the corrected bill; then it is cancelled `
          + 'and the corrected one, with a new number, takes its place. Money already paid on it is set against the new one.'
        : `Raise a corrected bill from ${bill.docNo}? A new draft opens at the counter with the same items, `
          + 'prices, discount and date, and takes its own number when it is paid.',
    ))) return

    const result = await amendBill(db, { billId: bill.id, registerId, actorId: user.id })
    if (!result.ok) {
      setError(isCorrectionRefusal(result) ? correctionMessage(result) : `That bill could not be corrected: ${result.code}.`)
      return
    }

    /* The draft is on this counter now, and the counter picks up its open
       drafts when it mounts. Nothing else to hand over. */
    setOpen(null)
    goTo('billing')
  }

  async function undoReturn(returnId: string, docNo: string) {
    if (!(await ask(`Cancel ${docNo}? The goods go back out of stock and the refund is taken back.`))) return
    setError(null)
    const result = await cancelReturn(db, { returnId, actorId: user.id })
    if (!result.ok) {
      setError(periodClosedMessage(result.closedThrough))
      return
    }
    if (open) {
      setOpen(await loadBillDetail(db, open.id))
      setReturns(await listReturns(db, open.id))
    }
    await refresh()
  }

  async function reprint(billId: string) {
    const result = await printBill(db, billId)
    if (result.ok) {
      setNote('Sent to the printer.')
      setCreditNoteFor(null)
      setTimeout(() => setNote(null), 5000)
      return
    }
    setError(result.message)
  }

  /* Looking, as opposed to printing.

     "Print sheet" opens the operating system's dialog, which is right for
     printing and wrong for checking: somebody who only wants to see what the
     customer will be handed had to open a dialog built for choosing trays, read
     the thumbnail in it, and cancel. */
  async function previewSheet(billId: string) {
    const result = await previewBillSheet(db, billId)
    if (!result.ok) { setError(result.message); return }
    setError(null)
    setSheet({ html: result.html, docNo: result.docNo })
  }

  /* The roll goes straight to the till printer; a sheet goes through the
     operating system's print dialog, because choosing a tray or Save as PDF is
     the point of asking for one. */
  async function printSheet(billId: string) {
    const result = await printBillSheet(db, billId)
    if (result.ok) {
      setNote('Opening the print dialog.')
      setCreditNoteFor(null)
      setTimeout(() => setNote(null), 5000)
      return
    }
    setError(result.message)
  }

  /* A return has been a row in this table and nothing else: the customer walked
     out with the money and no paper. Under GST the credit note is the document,
     and a registered buyer cannot reverse the purchase at their end without
     one. */
  async function printCreditNote(returnId: string) {
    const result = await printCreditNoteSheet(db, returnId)
    if (result.ok) {
      setNote('Opening the print dialog.')
      setCreditNoteFor(null)
      setTimeout(() => setNote(null), 5000)
      return
    }
    setError(result.message)
  }

  async function doCancel(billId: string) {
    setError(null)
    const reason = window.prompt('Why is this bill being cancelled?')
    if (reason === null) return

    const result = await cancelBill(db, { billId, reason, actorId: user.id })
    if (!result.ok) {
      setError(
        result.code === 'HAS_RETURNS'
          ? `This bill has ${result.returnCount} return(s) against it. Cancel those first.`
          : result.code === 'PERIOD_CLOSED'
            ? periodClosedMessage(result.closedThrough)
            : result.code === 'NOT_ARRIVED'
              ? NOT_ARRIVED_MESSAGE
              : `Payments have been recorded against this bill. Cancel those first.`,
      )
      return
    }
    setOpen(null)
    await refresh()
  }

  /* A hundred bills is a hundred tab stops unless the list is one. Arrows move
     down it, Enter opens the bill — the same keys as every other list here. */
  const pick = usePickList({
    count: bills.length,
    as: 'grid',
    onPick: (i) => {
      const row = bills[i]
      if (row) void loadBillDetail(db, row.id).then(setOpen)
    },
  })

  return (
    <>
      {confirmUi}
      {error && <div style={{ marginBottom: 14 }}><Alert>{error}</Alert></div>}
      {note && (
        <div style={{ marginBottom: 14 }}>
          <Alert kind="ok">
            {note}
            {creditNoteFor && (
              <button
                className="btn ghost sm" style={{ marginLeft: 10 }}
                onClick={() => void printCreditNote(creditNoteFor)}
              >
                Print credit note
              </button>
            )}
          </Alert>
        </div>
      )}

      <div className="filter-bar" style={{ marginBottom: 14 }}>
        <DateRangePicker value={range} onChange={setRange} />

        <div className="segment">
          {STATUSES.map((s) => (
            <button key={s.id} type="button" aria-pressed={status === s.id} onClick={() => setStatus(s.id)}>
              {s.label}
            </button>
          ))}
        </div>

        <input
          className="input" style={{ width: 200 }} type="search"
          placeholder="Number or customer"
          value={search} onChange={(e) => setSearch(e.target.value)}
        />

        <div style={{ flex: 1 }} />
        <span className="filter-count">
          {total === 0 ? 'Nothing here' : showing(page, bills.length, total)}
        </span>
      </div>

      <div className="card card-scroll">
        <table>
          <thead>
            <tr>
              <th>Number</th>
              <th>Date</th>
              <th>Customer</th>
              <th>Cashier</th>
              <th className="r">Credit</th>
              <th className="r">Total</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody {...pick.listProps}>
            {bills.map((b, i) => (
              <tr key={b.id} {...pick.rowProps(i)}>
                <td className="num">{b.docNo}</td>
                <td className="num">{b.postingDate}</td>
                <td>{b.customerName ?? <span style={{ color: 'var(--ink-3)' }}>Walk-in</span>}</td>
                <td>{b.createdBy ?? '—'}</td>
                <td className="r">
                  {b.creditTotal > 0 ? <Rupees value={b.creditTotal} /> : <span style={{ color: 'var(--ink-3)' }}>—</span>}
                </td>
                <td className="r"><Rupees value={b.grandTotal} /></td>
                <td>
                  <DocStatusBadge status={b.docstatus} />
                  {b.returned && (
                    <span className="badge warn" style={{ marginLeft: 6 }} title="Some goods came back">
                      returned
                    </span>
                  )}
                  {(photos.get(b.id) ?? 0) > 0 && (
                    <span className="badge" style={{ marginLeft: 6 }} title="Has photographs attached">
                      {photos.get(b.id)} photo{photos.get(b.id) === 1 ? '' : 's'}
                    </span>
                  )}
                </td>
              </tr>
            ))}
            {bills.length === 0 && (
              <tr><td colSpan={7}><Empty>No bills match what you have asked for</Empty></td></tr>
            )}
          </tbody>
        </table>
      </div>

      {total > PAGE && (
        <div className="filter-bar" style={{ marginTop: 12 }}>
          <button className="btn sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
            Newer
          </button>
          <button
            className="btn sm"
            disabled={(page + 1) * PAGE >= total}
            onClick={() => setPage((p) => p + 1)}
          >
            Older
          </button>
          <span className="filter-count">Page {page + 1} of {Math.ceil(total / PAGE)}</span>
        </div>
      )}

      {open && (
        <Modal
          wide
          title={open.docNo}
          onClose={() => setOpen(null)}
          footer={
            <>
              {canCancel && open.docstatus === 1 && (
                <button className="btn danger" onClick={() => void doCancel(open.id)}>Cancel bill</button>
              )}
              <span style={{ flex: 1 }} />
              {/* `printBill` has existed since v1 and had exactly one caller,
                  the counter. A customer who has lost their bill was, until
                  now, told to find it. */}
              <button className="btn" onClick={() => void reprint(open.id)}>Print again</button>
              <button className="btn" onClick={() => void previewSheet(open.id)}>Preview A4</button>
              <button className="btn" onClick={() => void printSheet(open.id)}>Print A4</button>
              {canSell && open.docstatus === 1 && (
                <button className="btn" onClick={() => sellAgain(open)}>Sell these again</button>
              )}
              {canEdit && open.docstatus === 1 && (
                <button className="btn" onClick={() => void amend(open)}>Edit bill</button>
              )}
              {canEdit && open.docstatus === 2 && (
                <button className="btn" onClick={() => void amend(open)}>Raise a corrected bill</button>
              )}
              {open.docstatus === 1 && anythingLeft(open) && (
                canReturn
                  ? <button className="btn" onClick={() => setReturning(true)}>Take goods back</button>
                  /* Said rather than hidden: a cashier who cannot refund should know
                     that is the reason, not wonder where the button went. */
                  : <button className="btn" disabled title="Taking goods back needs permission">
                      Take goods back
                    </button>
              )}
              <button className="btn" onClick={() => setOpen(null)}>Close</button>
            </>
          }
        >
          <BillBody
            bill={open}
            returns={returns}
            canUnreturn={canUnreturn}
            canAttach={canAttach}
            onCreditNote={(returnId) => void printCreditNote(returnId)}
            onUndoReturn={(returnId, docNo) => void undoReturn(returnId, docNo)}
            onAttachmentsChange={() => void refresh()}
          />
        </Modal>
      )}

      {open && returning && (
        <ReturnSheet
          bill={open}
          onClose={() => setReturning(false)}
          onDone={async (message, returnId) => {
            setReturning(false)
            setNote(message)
            setCreditNoteFor(returnId)
            setTimeout(() => { setNote(null); setCreditNoteFor(null) }, 8000)
            setOpen(await loadBillDetail(db, open.id))
            await refresh()
          }}
        />
      )}

      {sheet && <SheetPreview html={sheet.html} docNo={sheet.docNo} onClose={() => setSheet(null)} />}
    </>
  )
}

/** "1–50 of 214", or "214 bills" when they all fit. */
function showing(page: number, shown: number, total: number): string {
  if (total <= PAGE) return `${total} ${total === 1 ? 'bill' : 'bills'}`
  const first = page * PAGE + 1
  return `${first}–${first + shown - 1} of ${total}`
}

/** Whether anything on the bill has not already come back. */
function anythingLeft(bill: BillDetail): boolean {
  return bill.items.some((i) => i.qty - i.returnedQty > 0)
}

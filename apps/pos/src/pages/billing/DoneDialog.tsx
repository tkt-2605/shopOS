import { useRef, useState } from 'react'
import { useCore } from '../../core/CoreProvider'
import { printBill, printsOnSave } from '../../core/print'
import { previewBillSheet } from '../../core/printHtml'
import { Modal, Alert, Rupees } from '../../ui/components'

/** A bill just taken: what it was numbered and what it came to. */
export interface CompletedBill {
  billId: string
  docNo: string
  total: number
  points: number
  /** The change to hand back, when the cashier typed what was handed over. */
  change?: number
  /** The bill this one corrected, now cancelled, and what was already paid on it that this one took. */
  corrected?: { docNo: string; applied: number }
}

/** The bill is saved; this is where it is printed again or seen on A4. */
export function DoneDialog({ done, printMsg, onPrintMsg, onSheet, onNewBill, onClose }: {
  done: CompletedBill
  printMsg: string | null
  onPrintMsg: (message: string | null) => void
  onSheet: (sheet: { html: string; docNo: string }) => void
  onNewBill: () => void
  onClose: () => void
}) {
  const { db } = useCore()
  /* Read once, when the bill is done: whether the receipt already went to the
     printer decides whether this button prints it or prints it again. */
  const [byHand] = useState(() => !printsOnSave())
  // Enter on the window starts the next bill: the button it lands on.
  const next = useRef<HTMLButtonElement>(null)
  const print = () => { void printBill(db, done.billId).then((r) => onPrintMsg(r.ok ? null : r.message)) }
  return (
    <Modal
      title="Bill complete"
      onClose={onClose}
      initialFocus={next}
      keys={[{ key: 'p', run: print }]}
      footer={<>
        <button className="btn" onClick={print}>
          {byHand ? 'Print bill' : 'Print again'} <span className="key-hint">P</span>
        </button>
        {/* Over this dialog, with the counter untouched behind both. */}
        <button className="btn" onClick={() => {
          void previewBillSheet(db, done.billId).then((r) => {
            if (!r.ok) { onPrintMsg(r.message); return }
            onPrintMsg(null)
            onSheet({ html: r.html, docNo: r.docNo })
          })
        }}>A4 preview</button>
        <button ref={next} className="btn primary" onClick={onNewBill}>New bill <span className="key-hint">Enter</span></button>
      </>}
    >
      <div style={{ fontSize: 15 }}>
        <strong className="num">{done.docNo}</strong>
      </div>
      <div style={{ fontSize: 26, fontWeight: 700 }}><Rupees value={done.total} /></div>
      {done.change !== undefined && done.change > 0 && (
        <div className="done-change">Give back <Rupees value={done.change} /></div>
      )}
      {done.corrected && (
        <Alert kind="ok">
          Replaces {done.corrected.docNo}, which is now cancelled.
          {done.corrected.applied > 0 && <> <Rupees value={done.corrected.applied} /> already paid on it is set against this bill.</>}
        </Alert>
      )}
      {done.points > 0 && <Alert kind="ok">{done.points} loyalty points earned</Alert>}
      {byHand && !printMsg && <div className="done-note">Saved without printing. Press P or Print bill for a receipt.</div>}
      {printMsg && <Alert kind="warn">{printMsg} The bill is saved — you can print it again.</Alert>}
    </Modal>
  )
}

import { useEffect, useState } from 'react'
import {
  DocFormat as Fmt, listBills, type PaperSize, type ReceiptDoc, type SqlDriver, type TemplateProblem, type Receipt,
} from '@shopos/core'
import { Card, Alert } from '../../ui/components'
import { rollDocFor } from '../../core/print'
import { sheetDocFor } from '../../core/printHtml'
import { RasterLine } from './RasterLine'
import { templateProblemText } from './draft'

export type Preview =
  | { kind: 'roll'; lines: ReturnType<typeof Receipt.previewLines> }
  | { kind: 'sheet'; html: string }

/**
 * The last bill the shop saved, read by the same code the printer is fed
 * from -- so "My last bill" in the preview is that bill, as it would print
 * today. 'none' when there is no bill yet; null until asked or while reading.
 */
export function useLastBill(db: SqlDriver, wanted: boolean): { roll: ReceiptDoc; sheet: ReceiptDoc } | null | 'none' {
  const [last, setLast] = useState<{ roll: ReceiptDoc; sheet: ReceiptDoc } | null | 'none'>(null)
  useEffect(() => {
    if (!wanted) return
    let live = true
    void (async () => {
      const [bill] = await listBills(db, { status: 'live', limit: 1 })
      const roll = bill ? await rollDocFor(db, bill.id) : null
      const sheet = bill ? await sheetDocFor(db, bill.id) : null
      if (live) setLast(roll && sheet ? { roll, sheet } : 'none')
    })()
    return () => { live = false }
  }, [db, wanted])
  return last
}

/** What the paper will look like: the roll's own characters, or the sheet's own page. */
export function PreviewCard({ paper, preview, templateFaults, from, onFrom, noBillYet }: {
  paper: PaperSize
  preview: Preview | null
  templateFaults: TemplateProblem[]
  from: 'sample' | 'last'
  onFrom: (from: 'sample' | 'last') => void
  noBillYet: boolean
}) {
  return (
      <Card title={`Preview — ${Fmt.paperLabel(paper)}`}>
        <div className="segment" style={{ marginBottom: 8 }}>
          <button type="button" aria-pressed={from === 'sample'} onClick={() => onFrom('sample')}>
            A sample bill
          </button>
          <button type="button" aria-pressed={from === 'last'} onClick={() => onFrom('last')}>
            My last bill
          </button>
        </div>
        {noBillYet && (
          <p className="format-note">No bill has been saved yet, so the sample is shown.</p>
        )}
        {preview?.kind === 'roll' && (
          <>
            <p className="format-note">
              The characters and the columns are exactly what the printer will
              produce. Type size is shown close to it rather than to the
              millimetre. Tamil and the ₹ sign are not available on a thermal
              receipt — the printer carries neither.
            </p>
            <div className={`receipt-preview paper-${paper}`}>
              {preview.lines.map((line, i) => (
                <div
                  key={i}
                  className={[
                    'receipt-line',
                    `align-${line.align}`,
                    line.banner ? 'banner' : '',
                    line.tall ? 'tall' : '',
                    line.small ? 'small' : '',
                    line.bold ? 'bold' : '',
                  ].filter(Boolean).join(' ')}
                >
                  {line.raster ? <RasterLine raster={line.raster} paper={paper} /> : (line.text || ' ')}
                </div>
              ))}
            </div>
          </>
        )}

        {preview?.kind === 'sheet' && templateFaults.length > 0 && (
          <>
            {templateFaults.map((fault, i) => <Alert key={i}>{templateProblemText(fault)}</Alert>)}
            <p className="format-note">
              Until that is fixed the preview below shows the built-in design —
              which is also what would print, rather than a broken page.
            </p>
          </>
        )}

        {preview?.kind === 'sheet' && (
          <>
            <p className="format-note">
              This is the page itself, not a drawing of it — the same HTML the
              printer is handed. A sheet goes through the print dialog, where it
              can be sent to a printer or saved as a PDF. Tamil and the ₹ sign
              work here, unlike on the thermal roll.
            </p>
            {/* srcdoc, so the page is its own document and the app's own
                styling cannot leak into what is meant to be the printed sheet. */}
            <iframe
              className={`sheet-preview paper-${paper}`}
              title="Invoice preview"
              srcDoc={preview.html}
            />
          </>
        )}
      </Card>
  )
}

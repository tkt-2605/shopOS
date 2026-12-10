import { useState } from 'react'
import { labelsHtml, adjustedSheet, LABEL_LAYOUTS, type LabelLayout, type ProductListItem, type SheetAdjust } from '@shopos/core'
import { Modal } from '../../ui/components'
import { printHtml } from '../../core/printHtml'

/**
 * Price labels with a barcode, for the items ticked on the Items page: how
 * many of each, which sheet or roll, and how many labels of a part-used sheet
 * are already gone. Prints through the ordinary print dialog, so any printer
 * Windows knows will do -- an A4 laser with sticker sheets or a label printer.
 *
 * The label carries the item's own barcode, so it scans at the counter like
 * the pack's. An item with no barcode prints with its name and price only, and
 * the dialog says which.
 */

const LAYOUT_KEY = 'shopos.labels.layout'

/* Per computer and per sheet: how this printer and this brand of sheet need
   trueing up is a fact about the two of them, not about the shop. */
const adjustKey = (layout: LabelLayout) => `shopos.labels.adjust.${layout}`

function savedAdjust(layout: LabelLayout): SheetAdjust {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(adjustKey(layout)) ?? '{}')
    return parsed && typeof parsed === 'object' ? (parsed as SheetAdjust) : {}
  } catch { return {} }
}

/** The six measurements, in the order a ruler meets them. */
const MEASURES: { key: keyof SheetAdjust; label: string }[] = [
  { key: 'top', label: 'Top edge to first label' },
  { key: 'left', label: 'Left edge to first label' },
  { key: 'labelW', label: 'Label width' },
  { key: 'labelH', label: 'Label height' },
  { key: 'gapX', label: 'Gap between columns' },
  { key: 'gapY', label: 'Gap between rows' },
]

function savedLayout(): LabelLayout {
  const saved = localStorage.getItem(LAYOUT_KEY)
  return saved && saved in LABEL_LAYOUTS ? (saved as LabelLayout) : 'a4-65'
}

export function LabelsDialog({ items, onClose }: { items: readonly ProductListItem[]; onClose: () => void }) {
  const [layout, setLayout] = useState<LabelLayout>(savedLayout)
  const [copies, setCopies] = useState<Record<string, number>>(() => Object.fromEntries(items.map((p) => [p.id, 1])))
  const [skip, setSkip] = useState(0)
  const [adjust, setAdjust] = useState<SheetAdjust>(() => savedAdjust(savedLayout()))
  const [problem, setProblem] = useState<string | null>(null)
  const sheet = LABEL_LAYOUTS[layout]
  // A sheet has rows to skip; a roll, even two across, starts fresh each time.
  const onSheet = sheet.rows > 1
  const canLineUp = sheet.cols * sheet.rows > 1
  const trued = adjustedSheet(layout, adjust)
  const shown: Record<keyof SheetAdjust, number> = {
    top: trued.top, left: trued.left, labelW: trued.label.w, labelH: trued.label.h, gapX: trued.gapX, gapY: trued.gapY,
  }

  function pickLayout(next: LabelLayout) {
    setLayout(next)
    setAdjust(savedAdjust(next))
  }

  function measure(key: keyof SheetAdjust, value: string) {
    const n = Number(value)
    const next = { ...adjust, [key]: Number.isFinite(n) ? n : undefined }
    setAdjust(next)
    localStorage.setItem(adjustKey(layout), JSON.stringify(next))
  }

  function resetMeasures() {
    setAdjust({})
    localStorage.removeItem(adjustKey(layout))
  }

  async function printTest() {
    localStorage.setItem(LAYOUT_KEY, layout)
    const result = await printHtml(labelsHtml({ layout, adjust, items: [], test: true }).html)
    if (!result.ok) setProblem(result.message)
  }

  const labels = labelsHtml({
    layout,
    skip,
    adjust,
    items: items.map((p) => ({ name: p.name, price: p.baseRate, mrp: p.mrp, code: p.barcode, copies: copies[p.id] ?? 0 })),
  })

  async function print() {
    localStorage.setItem(LAYOUT_KEY, layout)
    const result = await printHtml(labels.html)
    if (result.ok) onClose()
    else setProblem(result.message)
  }

  return (
    <Modal
      title={items.length === 1 ? `Labels for ${items[0]!.name}` : `Labels for ${items.length} items`}
      onClose={onClose}
      wide
      footer={<>
        <button className="btn" type="button" onClick={onClose}>Cancel</button>
        <button className="btn primary" type="button" disabled={labels.count === 0} onClick={() => void print()}>
          {labels.count === 1 ? 'Print 1 label' : `Print ${labels.count} labels`}
        </button>
      </>}
    >
      <div style={{ display: 'flex', gap: 16, alignItems: 'end', marginBottom: 12 }}>
        <label className="field" style={{ flex: 1 }}>
          <span>Labels</span>
          <select value={layout} onChange={(e) => pickLayout(e.target.value as LabelLayout)}>
            {Object.entries(LABEL_LAYOUTS).map(([key, s]) => <option key={key} value={key}>{s.name}</option>)}
          </select>
        </label>
        {onSheet && (
          <label className="field" style={{ width: 200 }}>
            <span>Already used on this sheet</span>
            <input type="number" min={0} max={sheet.cols * sheet.rows - 1} value={skip}
              onChange={(e) => setSkip(Math.max(0, Number(e.target.value) || 0))} />
          </label>
        )}
      </div>

      {canLineUp && (
        <details style={{ marginBottom: 12 }}>
          <summary>Line up with your sheet</summary>
          <p className="note" style={{ margin: '6px 0 8px' }}>
            Print a test sheet on plain paper and hold it against a sticker sheet up to the light. If the boxes are off,
            measure your sticker sheet with a ruler and put its numbers here, in millimetres. Kept on this computer for this kind of sheet.
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
            {MEASURES.map((m) => (
              <label key={m.key} className="field">
                <span>{m.label}</span>
                <input type="number" step={0.1} min={0} className="num" aria-label={m.label}
                  value={shown[m.key]} onChange={(e) => measure(m.key, e.target.value)} />
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
            <button className="btn" type="button" onClick={() => void printTest()}>Print a test sheet</button>
            <button className="btn ghost" type="button" onClick={resetMeasures}>Back to the sheet's own sizes</button>
          </div>
        </details>
      )}

      <table>
        <thead><tr><th>Item</th><th>Barcode</th><th style={{ width: 110 }}>How many</th></tr></thead>
        <tbody>
          {items.map((p) => (
            <tr key={p.id}>
              <td>{p.name}</td>
              <td>{p.barcode ?? <span className="note">none -- name and price only</span>}</td>
              <td>
                <input type="number" min={0} max={500} aria-label={`How many labels for ${p.name}`} value={copies[p.id] ?? 0}
                  onChange={(e) => setCopies((c) => ({ ...c, [p.id]: Math.min(500, Math.max(0, Number(e.target.value) || 0)) }))} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="note" style={{ marginTop: 10 }}>
        {labels.count} label{labels.count === 1 ? '' : 's'} on {labels.pages} {onSheet ? 'sheet' : 'page'}{labels.pages === 1 ? '' : 's'}.
        {labels.withoutBars.length > 0 && ` ${labels.withoutBars.length} without a barcode.`}
        {' '}In the print dialog, set the scale to 100% (actual size), or the labels will not line up.
      </p>
      {problem && <p className="error">{problem}</p>}
    </Modal>
  )
}

import { useState } from 'react'
import { labelsHtml, LABEL_LAYOUTS, type LabelLayout, type ProductListItem } from '@shopos/core'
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

function savedLayout(): LabelLayout {
  const saved = localStorage.getItem(LAYOUT_KEY)
  return saved && saved in LABEL_LAYOUTS ? (saved as LabelLayout) : 'a4-65'
}

export function LabelsDialog({ items, onClose }: { items: readonly ProductListItem[]; onClose: () => void }) {
  const [layout, setLayout] = useState<LabelLayout>(savedLayout)
  const [copies, setCopies] = useState<Record<string, number>>(() => Object.fromEntries(items.map((p) => [p.id, 1])))
  const [skip, setSkip] = useState(0)
  const [problem, setProblem] = useState<string | null>(null)
  const sheet = LABEL_LAYOUTS[layout]
  const onSheet = sheet.cols * sheet.rows > 1

  const labels = labelsHtml({
    layout,
    skip,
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
          <select value={layout} onChange={(e) => setLayout(e.target.value as LabelLayout)}>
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

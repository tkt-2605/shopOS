import { DocFormat as Fmt, Receipt, type Block } from '@shopos/core'
import { Field } from '../../ui/components'
import { useCore } from '../../core/CoreProvider'

/** Only the blocks that have something to set say anything here. */
export function BlockOptions({ block, onChange }: {
  block: Block
  onChange: (opts: Fmt.BlockOpts) => void
}) {
  const batchesOn = useCore().features.batchExpiry
  switch (block.kind) {
    case 'title':
      return (
        <div className="block-opts">
          <Field label="Words across the top">
            <input
              className="input"
              value={block.opts?.label ?? ''}
              placeholder="TAX INVOICE"
              onChange={(e) => onChange({ ...block.opts, label: e.target.value })}
            />
          </Field>
          <label className="block-check">
            <input
              type="checkbox"
              checked={block.opts?.schemeLine !== false}
              onChange={(e) => onChange({ ...block.opts, schemeLine: e.target.checked })}
            />
            Print the composition sentence under the title
          </label>
          {block.opts?.schemeLine === false && (
            <p className="block-note bad">
              Off. GST rules ask a composition dealer to print this sentence on every bill of
              supply; a bill without it can be questioned in an inspection.
            </p>
          )}
        </div>
      )

    case 'text':
      return (
        <div className="block-opts">
          <Field label="Your line">
            <input
              className="input"
              value={block.opts?.body ?? ''}
              placeholder="Queries: {{shop.phone}}"
              onChange={(e) => onChange({ ...block.opts, body: e.target.value })}
            />
          </Field>
          <p className="block-note">
            {Fmt.TOKENS.map((t) => `{{${t.token}}}`).join('  ')}
          </p>
        </div>
      )

    case 'space':
      return (
        <Field label="Blank lines">
          <input
            className="input num"
            type="number"
            min={1}
            max={6}
            value={block.opts?.lines ?? 1}
            onChange={(e) => onChange({ ...block.opts, lines: Number(e.target.value) })}
          />
        </Field>
      )

    case 'logo':
      return (
        <Field label="Height on paper (mm)">
          <input
            className="input num"
            type="number"
            min={5}
            max={Receipt.LOGO_MAX_MM}
            value={block.opts?.height ?? Receipt.LOGO_DEFAULT_MM}
            onChange={(e) => onChange({ ...block.opts, height: Number(e.target.value) })}
          />
        </Field>
      )

    case 'items':
      return (
        <>
          <label className="block-check">
            <input
              type="checkbox"
              checked={block.opts?.mrpSaving !== false}
              onChange={(e) => onChange({ ...block.opts, mrpSaving: e.target.checked })}
            />
            Print “MRP 12.00 · Save 24.00” under an item sold below its MRP
          </label>
          <label className="block-check">
            <input
              type="checkbox"
              checked={Fmt.printsBatchLine(block.opts, batchesOn)}
              onChange={(e) => onChange({ ...block.opts, batchLine: e.target.checked })}
            />
            Print “Batch B101 Exp 03/2027” under an item that came out of a batch
          </label>
        </>
      )

    case 'savings':
      return (
        <Field label="Words before the amount">
          <input
            className="input"
            value={block.opts?.label ?? ''}
            placeholder="You saved"
            onChange={(e) => onChange({ ...block.opts, label: e.target.value })}
          />
        </Field>
      )

    default:
      return null
  }
}

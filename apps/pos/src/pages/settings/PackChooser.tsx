import { useState } from 'react'
import { FEATURE_LIST, FEATURE_PACKS, packOf, packSwitches, type FeaturePack, type SwitchKey } from '@shopos/core'
import { useCore } from '../../core/CoreProvider'
import { useConfirm } from '../../ui/useConfirm'
import { Card } from '../../ui/components'

/**
 * A starting point for the switches below: Simple, Retail, Wholesale, Pharmacy
 * or Construction (`domain/featureList.ts`).
 *
 * Choosing one sets the switches as that kind of shop usually wants them, one
 * audited change per switch, after saying which will move. Every switch can
 * still be changed by hand afterwards; the card then says Custom. Nothing a
 * switch hides is deleted, so choosing a smaller pack loses nothing.
 */
export function PackChooser() {
  const { features, setFeatureFlag } = useCore()
  const [confirmUi, ask] = useConfirm()
  const [busy, setBusy] = useState(false)
  const now = packOf(features as unknown as Record<SwitchKey, boolean>)
  const names = new Map(FEATURE_LIST.map((f) => [f.key, f.name]))

  async function choose(pack: FeaturePack) {
    const want = packSwitches(pack)
    const moves = (Object.keys(want) as SwitchKey[]).filter((k) => Boolean((features as unknown as Record<SwitchKey, boolean>)[k]) !== want[k])
    if (moves.length === 0) return
    const on = moves.filter((k) => want[k]).map((k) => names.get(k))
    const off = moves.filter((k) => !want[k]).map((k) => names.get(k))
    const name = FEATURE_PACKS.find((p) => p.id === pack)!.name
    const ok = await ask(
      `Set this shop up as ${name}?`
      + (on.length ? ` On: ${on.join(', ')}.` : '')
      + (off.length ? ` Off: ${off.join(', ')}.` : '')
      + ' Nothing already saved is deleted.',
    )
    if (!ok) return
    setBusy(true)
    try {
      for (const key of moves) await setFeatureFlag(key, want[key])
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card title={`What kind of shop: ${now === 'custom' ? 'Custom' : FEATURE_PACKS.find((p) => p.id === now)!.name}`}>
      <div className="settings-option-note" style={{ marginBottom: 8 }}>
        A starting point for the switches below. Any switch can be changed afterwards. Features that come with a
        plan or are sold separately, such as more counters or the online shop, are on Settings, Licence.
      </div>
      <div className="pack-row" role="group" aria-label="What kind of shop">
        {FEATURE_PACKS.map((p) => (
          <button
            key={p.id} type="button" disabled={busy}
            className={`btn sm ${now === p.id ? 'primary' : ''}`}
            aria-pressed={now === p.id} title={p.says}
            onClick={() => void choose(p.id)}
          >
            {p.name}
          </button>
        ))}
      </div>
      {confirmUi}
    </Card>
  )
}

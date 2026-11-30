import { useEffect, useState } from 'react'
import { useCore } from '../../core/CoreProvider'
import { Card, Alert } from '../../ui/components'
import {
  vendorBackupReady, vendorBackupOn, setVendorBackup, lastVendorRun, type VendorRun,
} from '../../core/vendorBackup'
import { Switch, whenWas } from './parts'

/**
 * The copy of each day's backup kept with ShopOS support. Shown only when this
 * copy of ShopOS can send one: it carries support's key and address.
 */
export function VendorBackupCard() {
  const { db } = useCore()
  const [ready, setReady] = useState(false)
  const [on, setOn] = useState(true)
  const [run] = useState<VendorRun | null>(lastVendorRun)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void vendorBackupReady().then(setReady)
    void vendorBackupOn(db).then(setOn)
  }, [db])

  if (!ready) return null

  async function change(next: boolean) {
    setError(null)
    try {
      await setVendorBackup(db, next)
      setOn(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <Card title="A copy with ShopOS support">
      <Switch
        id="backup-to-vendor"
        on={on}
        onChange={(next) => void change(next)}
        title="Send a copy of each day's backup to ShopOS support"
        note={'Once a day, by this shop’s email, locked so that only ShopOS support can open it. If this computer '
          + 'is lost or breaks, support can give the shop its books back. It holds everything the shop keeps, '
          + 'customers included; switch it off and none is sent.'}
      />
      {on && run && (
        <div className="settings-option-note" style={{ marginTop: 8 }}>
          Last copy {whenWas(run.at)}: {run.ok ? (run.text.startsWith('queued') ? 'waiting for the line' : 'sent') : run.text}
        </div>
      )}
      {error && <Alert kind="bad">{error}</Alert>}
    </Card>
  )
}

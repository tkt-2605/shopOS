import { useState } from 'react'
import type { Readiness } from '@shopos/core'
import { useCore } from '../../core/CoreProvider'
import { appReadiness } from '../../core/readiness'
import { Card } from '../../ui/components'

/**
 * "Ready to update?" on demand: whether this till's database is in a state an
 * update can safely start from (`core/readiness.ts`, `services/readiness.ts`).
 *
 * On a button rather than on opening the screen, because it reads the whole
 * file and every table's links, which takes a moment on a large shop. The same
 * answer goes to support with each day's health report.
 */
export function ReadyToUpdateCard() {
  const { db } = useCore()
  const [result, setResult] = useState<Readiness | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)

  async function check() {
    setBusy(true)
    setFailed(null)
    try {
      setResult(await appReadiness(db))
    } catch (err) {
      setFailed(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const stops = result?.items.filter((i) => i.level === 'stop').length ?? 0
  const title = result === null ? 'Ready to update?'
    : result.ready ? 'Ready to update' : `Not ready to update: ${stops} to sort out first`

  return (
    <Card
      title={title}
      actions={<button className="btn sm" disabled={busy} onClick={() => void check()}>{busy ? 'Checking…' : 'Check now'}</button>}
    >
      {result === null && !failed && (
        <div className="settings-option-note">
          Before installing an update, check that this till&rsquo;s records are sound, synced and backed up.
        </div>
      )}
      {failed && <div className="settings-option-note warn-note">The check could not finish: {failed}</div>}
      {result && (
        <ul className="ready-list">
          {result.items.map((i) => (
            <li key={i.key} className={i.level === 'ok' ? 'ok' : 'todo'}>
              <span aria-hidden>{i.level === 'ok' ? '✓' : i.level === 'warn' ? '!' : '✗'}</span>
              <span>{i.says}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

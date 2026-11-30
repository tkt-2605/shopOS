import { invoke } from '@tauri-apps/api/core'
import { businessDate, getSetting, loadShopProfile, setSetting, tillRole, type SqlDriver } from '@shopos/core'
import { deviceSetting, setDeviceSetting } from './device'
import { logEvent } from './log'

/**
 * A sealed copy of each day's backup, emailed to ShopOS support
 * (`src-tauri/src/vendor_backup.rs`).
 *
 * The shop's choice, and the shop's setting rather than one machine's: on by
 * default, so a shop is covered without setting anything up, and switched off
 * on the Backups screen. Sent by the main till only -- every till holds the
 * same books once synced, and one copy a day is the point -- and at most once
 * a business day, whatever number of backups that day takes.
 */
export const VENDOR_SETTING = 'backup_to_vendor'
const LAST_DAY = 'vendor_backup_day'
const LAST_RUN = 'vendor_backup_last'

export interface VendorRun {
  ok: boolean
  /** "sent", "queued...", or why it did not go. */
  text: string
  at: string
}

/** Whether this build can send backups to support at all: it carries the key and address. */
export function vendorBackupReady(): Promise<boolean> {
  return invoke<boolean>('backup_vendor_ready').catch(() => false)
}

export async function vendorBackupOn(db: SqlDriver): Promise<boolean> {
  return (await getSetting(db, VENDOR_SETTING)) !== '0'
}

export async function setVendorBackup(db: SqlDriver, on: boolean): Promise<void> {
  await setSetting(db, VENDOR_SETTING, on ? '1' : '0')
}

export function lastVendorRun(): VendorRun | null {
  const raw = deviceSetting(LAST_RUN)
  if (!raw) return null
  try {
    const run = JSON.parse(raw) as Partial<VendorRun>
    return typeof run.at === 'string' ? { ok: run.ok === true, text: String(run.text ?? ''), at: run.at } : null
  } catch {
    return null
  }
}

/**
 * Sends `name` if today's has not gone yet, the shop has it switched on and
 * this till is the one that sends. Never throws: a backup that did not reach
 * support is recorded and logged, and the backup itself stands.
 */
export async function sendBackupToVendor(db: SqlDriver, name: string, now = new Date()): Promise<VendorRun | null> {
  const today = businessDate(now)
  if (deviceSetting(LAST_DAY) === today) return null
  if (!await vendorBackupReady() || !await vendorBackupOn(db)) return null
  if (await tillRole(db) === 'till') return null

  let run: VendorRun
  try {
    const shop = (await loadShopProfile(db)).name || 'Shop'
    const text = await invoke<string>('backup_to_vendor', { name, shop })
    run = { ok: true, text, at: new Date().toISOString() }
    await setDeviceSetting(LAST_DAY, today).catch(() => false)
  } catch (err) {
    run = { ok: false, text: typeof err === 'string' ? err : err instanceof Error ? err.message : String(err), at: new Date().toISOString() }
  }
  logEvent(run.ok ? 'info' : 'warn', 'backup', `copy to support: ${run.text}`)
  await setDeviceSetting(LAST_RUN, JSON.stringify(run)).catch(() => false)
  return run
}

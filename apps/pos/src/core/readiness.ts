import { readyToUpdate, businessDate, type Readiness, type ReadinessItem, type SqlDriver } from '@shopos/core'
import { describeBackups } from './backup'

/**
 * "Ready to update?" with the one thing core cannot see: whether this machine
 * has a backup from today or yesterday. An update keeps a copy of its own
 * before migrating, but a recent backup is the one that is already off the
 * till's mind if the update goes wrong halfway (`update-rollout.md`, step 8).
 */
export async function appReadiness(db: SqlDriver, now = new Date()): Promise<Readiness> {
  const core = await readyToUpdate(db)
  const backup = await backupItem(now)
  const items = [...core.items, backup]
  return { ready: items.every((i) => i.level !== 'stop'), items, at: core.at }
}

async function backupItem(now: Date): Promise<ReadinessItem> {
  let dates: string[]
  try {
    dates = (await describeBackups()).filter((b) => b.kind !== 'safety').map((b) => b.date)
  } catch {
    return { key: 'backup', level: 'warn', says: 'The backups folder could not be read. Check Settings, Backups.' }
  }
  const today = businessDate(now)
  const yesterday = businessDate(new Date(now.getTime() - 24 * 60 * 60 * 1000))
  const newest = dates.sort().at(-1) ?? null
  if (newest !== null && newest >= yesterday) {
    return { key: 'backup', level: 'ok', says: newest === today ? 'A backup was taken today.' : 'A backup was taken yesterday.' }
  }
  return {
    key: 'backup', level: 'warn',
    says: newest === null ? 'No backup on this machine yet. Take one in Settings, Backups first.'
      : `The newest backup is from ${newest}. Take one in Settings, Backups first.`,
  }
}

/** What travels in the health report: the answer, and which checks stopped or warned. */
export function readinessBrief(r: Readiness): { ready: boolean; stops: string[]; warns: string[]; at: string } {
  return {
    ready: r.ready,
    stops: r.items.filter((i) => i.level === 'stop').map((i) => i.key),
    warns: r.items.filter((i) => i.level === 'warn').map((i) => i.key),
    at: r.at,
  }
}

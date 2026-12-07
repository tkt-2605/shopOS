import type { SqlDriver } from '@shopos/core'
import { startBackupTimer, type BackupResult } from './backup'
import { runStockCheck, startMaintenanceTimer } from './maintenance'
import { startReportSchedule } from './reportOut'
import { startSwitches } from './switches'

/**
 * The work a till does on its own once it is open: the daily backup, the weekly
 * stock replay, the report schedule and the vendor's switches. Started after
 * the counter is usable, never in front of it, and stopped together.
 *
 * Out of `CoreProvider` (roadmap Phase 2). Sync is not here: it is started and
 * restarted from more than one place (joining a shop starts it too), so it
 * stays where those are.
 */
export function startBackground(db: SqlDriver, onBackup: (result: BackupResult) => void): () => void {
  /* A shop opening for the day waits for nothing, and a backup that fails is
     reported on the Settings screen and by a dot in the top bar rather than
     blocking the till. The timer's first look is now; after that it follows
     the schedule chosen on this machine, 02:00 once a day unless changed. */
  const stopBackup = startBackupTimer(db, onBackup)

  /* The weekly stock replay, on the same two o'clock and behind the same
     reasoning: too slow to do on a screen, and useless if it only runs on
     machines that are left switched on overnight. It checks every night and
     does nothing on six of them, so a till that was off last Sunday gets its
     turn on Monday rather than waiting another week. */
  void runStockCheck(db)
  const stopMaintenance = startMaintenanceTimer(db, () => {})
  const stopReports = startReportSchedule(db)
  const stopSwitches = startSwitches(db)

  return () => {
    stopBackup()
    stopMaintenance()
    stopReports()
    stopSwitches()
  }
}

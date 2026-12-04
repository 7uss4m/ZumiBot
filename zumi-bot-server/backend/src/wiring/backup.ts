import { RestoreService } from '../core/backup/restoreService'
import type { BackupRoutes } from '../http/backup'
import type { WiringContext } from './context'

export interface BackupNeeds {
  // Running replies, as an update counts them: a restore restarts the server, which stops them.
  busy(): number
  // Ends this process so its supervisor starts it again (cli.ts wires it); absent in tests that never restore.
  relaunch: (() => void) | undefined
}

/** Backup and restore (docs/architecture/backup.md). The restore itself is applied at the next start (applyRestore.ts, app.ts). */
export function wireBackup(ctx: Pick<WiringContext, 'dataDir' | 'claudeDir' | 'home' | 'now' | 'out'>, needs: BackupNeeds) {
  const restore = new RestoreService({
    dataDir: ctx.dataDir,
    home: ctx.home,
    now: ctx.now,
    busy: needs.busy,
    relaunch: () => {
      if (needs.relaunch) needs.relaunch()
      else ctx.out('a restore waits: restart the server to apply it')
    }
  })
  const backupRoutes: BackupRoutes = {
    source: { dataDir: ctx.dataDir, claudeDir: ctx.claudeDir, home: ctx.home, version: __SERVER_VERSION__, now: ctx.now },
    restore
  }
  return { restore, backupRoutes }
}

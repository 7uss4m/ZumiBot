import { BACKUP_TEXT } from '@zumibot/shared/backup'
import { BackupError } from '../../core/backup/unpackBackup'
import { bool, str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type BackupHandlerDeps = Pick<HandlerDeps, 'restore'>

function forceOf(v: unknown): { force: boolean } {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError('options must be an object')
  return { force: bool((v as { force?: unknown }).force, 'force') }
}

// A file system error's message names a path on this server: the tab gets a fixed sentence, the log the code.
async function safe<T>(what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof BackupError || err instanceof TypeError) throw err
    console.error(`backup:${what} failed: ${(err as NodeJS.ErrnoException).code ?? 'error'}`)
    throw new Error(BACKUP_TEXT.serverFailed)
  }
}

/** The backup:* RPC methods: a restore's steps. The download, upload pieces and status are HTTP routes (http/backup.ts). */
export function createBackupHandlers(d: BackupHandlerDeps): AreaHandlers {
  return {
    'backup:startRestore': async () => safe('startRestore', () => d.restore.start()),
    'backup:inspect': async (id) => {
      const s = str(id, 'id')
      return safe('inspect', () => d.restore.inspect(s))
    },
    'backup:restore': async (id, opts) => {
      const s = str(id, 'id')
      const o = forceOf(opts)
      return safe('restore', () => d.restore.restore(s, o))
    },
    'backup:cancel': async (id) => {
      const s = str(id, 'id')
      return safe('cancel', () => d.restore.cancel(s))
    }
  }
}

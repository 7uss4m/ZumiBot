import { ShareService } from '../core/share/shareService'
import { ShareStore } from '../core/share/shareStore'
import { renderExportPage, type ExportSource } from '../http/export'
import type { WiringContext } from './context'

const SWEEP_MS = 60 * 60_000

/**
 * Share links (docs/architecture/chat-export.md): the store, loaded now, the service and an hourly sweep of expired pages.
 * `shares.json` and `shares/` are named nowhere in the sync, so each server keeps its own links.
 */
export async function wireShares(ctx: Pick<WiringContext, 'dataDir' | 'undo'>, needs: { exports: ExportSource }) {
  const log = (line: string): void => console.error(line)
  const shareStore = new ShareStore(ctx.dataDir, { log })
  await shareStore.load()
  const sweep = (): void => {
    shareStore.sweep().catch(() => log('shares: sweep failed'))
  }
  sweep()
  const timer = setInterval(sweep, SWEEP_MS)
  timer.unref()
  ctx.undo.push('shares', async () => clearInterval(timer))
  const shares = new ShareService({ store: shareStore, render: (chatId, o) => renderExportPage(needs.exports, chatId, o) })
  return { shares, shareStore }
}

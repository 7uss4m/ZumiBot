import { join } from 'node:path'
import { createLimiter } from '../auth/rateLimit'
import { PanelAccess } from '../core/webpick/panelAccess'
import { WebPickRecorder, type WebPickRecorderDeps } from '../core/webpick/webPickRecorder'
import { WebPickStore } from '../core/webpick/webPickStore'
import { createWebPickHandler } from '../http/webPick'
import { createPanelHub, type PanelHub, type PanelHubDeps } from '../rpc/panelHub'
import type { WiringContext } from './context'

/** The user's own Chrome (docs/architecture/chrome-extension.md): the paired browsers, `/api/webpick/` and the side panel's hub. */
export function wireWebPick(ctx: Pick<WiringContext, 'config' | 'dataDir' | 'broadcast' | 'now' | 'undo'>, needs: WebPickRecorderDeps) {
  const access = new PanelAccess(ctx.now)
  const recorder = new WebPickRecorder(needs)
  let hub: PanelHub | null = null
  let paired = new Set<string>()
  const store = new WebPickStore({
    file: join(ctx.dataDir, 'web-pick.json'),
    now: ctx.now,
    changed: (view) => {
      const now = new Set(view.browsers.map((b) => b.id))
      access.keep(now)
      // Its open panels end with the pairing, not at the next ping.
      for (const id of paired) if (!now.has(id)) hub?.closeBrowser(id)
      paired = now
      ctx.broadcast({ event: 'webpick:changed', payload: view })
    }
  })
  ctx.undo.push('webPick', () => store.flush())
  const handler = createWebPickHandler({ store, access, limiter: createLimiter({ now: Date.now }), webDir: ctx.config.webDir })
  return {
    store,
    access,
    handler,
    /** Built once the owner's handlers are. */
    openHub(d: Omit<PanelHubDeps, 'record' | 'discard' | 'isValid'>): PanelHub {
      const opened = createPanelHub({
        ...d,
        record: (chatId, element) => recorder.record(chatId, element),
        discard: (chatId, ids) => recorder.discard(chatId, ids),
        isValid: async (id) => (await store.view()).browsers.some((b) => b.id === id)
      })
      hub = opened
      ctx.undo.push('panelHub', async () => opened.dispose())
      return opened
    }
  }
}

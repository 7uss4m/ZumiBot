import { createTabApplication } from '../core/webtab/tabApplication'
import type { WiringContext } from './context'

/** The tab beside Chrome's side panel (docs/architecture/chrome-extension.md). `send` reaches one panel socket. */
export async function wireWebTab(ctx: Pick<WiringContext, 'undo'>, needs: Parameters<typeof createTabApplication>[0]) {
  const tabs = await createTabApplication(needs)
  ctx.undo.push('webTab', () => tabs.close())
  return { tabs }
}

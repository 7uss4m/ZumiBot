import { createScreenApplication } from '../core/screen/screenApplication'
import type { WiringContext } from './context'

/** Share your screen (docs/architecture/screen-share.md). A bad ZUMIBOT_SCREEN_WAIT_MS stops the start-up here, naming the variable. */
export async function wireScreen(ctx: Pick<WiringContext, 'undo' | 'bridgeHttp'>) {
  const screens = await createScreenApplication({ http: ctx.bridgeHttp })
  ctx.undo.push('screens', () => screens.close())
  return { screens }
}

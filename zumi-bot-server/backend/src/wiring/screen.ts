import { createScreenApplication } from '../core/screen/screenApplication'
import type { WiringContext } from './context'

/** Share your screen (docs/architecture/screen-share.md). A bad ZUMIBOT_SCREEN_WAIT_MS stops the start-up here, naming the variable. */
export async function wireScreen(ctx: Pick<WiringContext, 'undo'>) {
  const screens = await createScreenApplication({})
  ctx.undo.push('screens', () => screens.close())
  return { screens }
}

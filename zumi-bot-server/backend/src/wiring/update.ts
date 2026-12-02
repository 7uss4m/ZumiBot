import { existsSync } from 'node:fs'
import { UPDATE_SITE } from '@zumibot/shared/update'
import { UpdateService, detectAvailability } from '../core/update/updateService'
import { devEnv } from '../devEnv'
import type { WiringContext } from './context'

export interface UpdateNeeds {
  // Running replies, as deploy's control socket counts them.
  busy(): number
  // Local mode's update asks the process to stop so the desktop shell starts it again (cli.ts wires it).
  restart: (() => void) | undefined
}

/** Self-update (docs/architecture/updates.md). */
export function wireUpdate(ctx: Pick<WiringContext, 'config' | 'dataDir' | 'broadcast' | 'undo'>, needs: UpdateNeeds) {
  const { config, dataDir } = ctx
  // Self-update (docs/architecture/updates.md). Busy counts running replies, as deploy's control socket does. It starts after
  // the control socket below, and stop() runs in the unwind. Not for a container, a non-installer layout or a Local mode
  // shell that keeps no updates: availability says why.
  const update = new UpdateService({
    dataDir,
    // Tests point it at a fake site, and sign its releases with a key of their own; both ignored in production.
    site: devEnv('ZUMIBOT_UPDATE_URL') ?? UPDATE_SITE,
    publicKey: devEnv('ZUMIBOT_TEST_RELEASE_KEY'),
    ...detectAvailability(config.mode, process.env, existsSync),
    current: __SERVER_VERSION__,
    busy: needs.busy,
    broadcast: (s) => ctx.broadcast({ event: 'update:changed', payload: s }),
    restart: needs.restart
  })
  ctx.undo.push('update', async () => update.stop())
  return { update }
}

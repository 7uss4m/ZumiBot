import { createJev } from '../core/jev/jev'
import { createJevClient } from '../core/jev/jevClient'
import { JevStore } from '../core/jev/jevStore'
import type { WiringContext } from './context'

/** Jev (docs/architecture/jev.md): its key's store, the client, and the service the moderator, routines and approvals ask. */
export function wireJev(ctx: Pick<WiringContext, 'dataDir'>) {
  const jevStore = new JevStore(ctx.dataDir)
  const jevClient = createJevClient({ key: () => jevStore.key() })
  const jev = createJev({ store: jevStore, client: jevClient })
  return { jevStore, jevClient, jev }
}

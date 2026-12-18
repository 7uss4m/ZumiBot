import { bool } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type UpdateHandlerDeps = Pick<HandlerDeps, 'update'>

// update:install and update:rollBack both take { force: boolean }.
function forceOf(v: unknown): { force: boolean } {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new TypeError('options must be an object')
  return { force: bool((v as { force?: unknown }).force, 'force') }
}

/** The update:* RPC methods: self-update and roll back. */
export function createUpdateHandlers(d: UpdateHandlerDeps): AreaHandlers {
  return {
    // seen(): a stale answer also starts a check, so a tab that connects or comes back gets the toast on its own.
    'update:status': async () => d.update.seen(),
    'update:check': async () => d.update.check(),
    'update:install': async (opts) => d.update.install(forceOf(opts)),
    'update:rollBack': async (opts) => d.update.rollBack(forceOf(opts)),
    'update:busy': async () => d.update.busy()
  }
}

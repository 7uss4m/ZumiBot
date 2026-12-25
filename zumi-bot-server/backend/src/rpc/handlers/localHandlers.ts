import { LOCAL_TEXT, LOCAL_TOKEN_MAX, localAddress } from '@zumibot/shared/localModels'
import type { AreaHandlers, HandlerDeps } from './deps'

export type LocalHandlerDeps = Pick<HandlerDeps, 'local'>

// Errors never quote a value: a token pasted into the wrong field is still a token.
function localPatch(v: unknown): { address?: string | null; token?: string | null } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new TypeError('patch must be an object')
  const { address, token, ...rest } = v as Record<string, unknown>
  if (Object.keys(rest).length > 0) throw new TypeError('patch holds an unknown field')
  const out: { address?: string | null; token?: string | null } = {}
  if (address !== undefined) {
    if (address !== null && localAddress(address) === null) throw new TypeError(LOCAL_TEXT.address)
    out.address = address as string | null
  }
  if (token !== undefined) {
    const t = typeof token === 'string' ? token.trim() : token
    // Printable ASCII only: anything else can't go in the header it is sent in.
    if (t !== null && (typeof t !== 'string' || t.length > LOCAL_TOKEN_MAX || !/^[!-~]+$/.test(t)))
      throw new TypeError('That does not look like a server token')
    out.token = t
  }
  return out
}

/** The local:* RPC methods: the model server's address, its token and what it serves. */
export function createLocalHandlers(d: LocalHandlerDeps): AreaHandlers {
  return {
    'local:status': async () => d.local.store.status(),
    'local:save': async (patch) => d.local.store.save(localPatch(patch)),
    'local:check': async () => d.local.check()
  }
}

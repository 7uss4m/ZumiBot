import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type EmbedsHandlerDeps = Pick<HandlerDeps, 'embeds'>

const ID_MAX = 64

function embedId(v: unknown): string {
  const id = str(v, 'id')
  if (id.length < 1 || id.length > ID_MAX) throw new TypeError(`id must be 1 to ${ID_MAX} characters`)
  return id
}

/** The embeds:* RPC methods: Settings › Website. The input is checked by the service (`parseEmbedInput`), not here. */
export function createEmbedsHandlers(d: EmbedsHandlerDeps): AreaHandlers {
  return {
    'embeds:list': () => d.embeds.list(),
    // The page sends null (or nothing) for a new embed.
    'embeds:save': (id, input) => d.embeds.save(id === null || id === undefined ? null : embedId(id), input),
    'embeds:remove': (id) => d.embeds.remove(embedId(id)),
    'embeds:rotateKey': (id) => d.embeds.rotateKey(embedId(id)),
    'embeds:status': () => d.embeds.status()
  }
}

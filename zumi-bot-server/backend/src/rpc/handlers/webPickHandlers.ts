import { WEB_PICK_CAPS } from '@zumibot/shared/webPick'
import { WebPickStoreError } from '../../core/webpick/webPickStore'
import { strMax } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

// Fixed sentences: a refusal never holds a code or a store message.
const TEXT = {
  unavailable: 'The Chrome extension is not available on this server',
  codes: 'Too many codes are waiting. Use one or wait for it to expire.',
  browsers: `At most ${WEB_PICK_CAPS.browsers} browsers can be connected. Remove one first.`,
  other: 'Something went wrong; try again.'
}

/** The webpick:* RPC methods: Settings › Chrome extension. */
export function createWebPickHandlers(d: Pick<HandlerDeps, 'webPick'>): AreaHandlers {
  const admin = () => {
    if (!d.webPick) throw new Error(TEXT.unavailable)
    return d.webPick
  }
  return {
    'webpick:list': async () => admin().store.view(),
    'webpick:pair': async () => {
      const a = admin()
      try {
        const { secret, expiresAt } = await a.store.code()
        return { code: `${a.origin()}#${secret}`, expiresAt }
      } catch (e) {
        throw new Error(e instanceof WebPickStoreError ? TEXT[e.code] : TEXT.other)
      }
    },
    'webpick:remove': async (id) => admin().store.remove(strMax(id, 'id', 64))
  }
}

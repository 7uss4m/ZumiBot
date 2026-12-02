import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type BrowsersHandlerDeps = Pick<HandlerDeps, 'browsers' | 'desktops'>

/** The browsers:* and desktops:* RPC methods: an agent's browser and desktop profiles. */
export function createBrowsersHandlers(d: BrowsersHandlerDeps): AreaHandlers {
  return {
    'browsers:status': (agent) => {
      if (!d.browsers) throw new Error('Browser unavailable')
      return d.browsers.status(str(agent, 'agent'))
    },
    'browsers:clear': (agent) => {
      if (!d.browsers) throw new Error('Browser unavailable')
      return d.browsers.clear(str(agent, 'agent'))
    },
    'desktops:status': (agent) => {
      if (!d.desktops) throw new Error('Desktop unavailable')
      return d.desktops.status(str(agent, 'agent'))
    },
    'desktops:clear': (agent) => {
      if (!d.desktops) throw new Error('Desktop unavailable')
      return d.desktops.clear(str(agent, 'agent'))
    }
  }
}

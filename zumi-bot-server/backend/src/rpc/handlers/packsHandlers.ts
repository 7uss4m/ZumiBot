import { PACK_TEXT, parseExportRequest } from '@zumibot/shared/agentPack'
import { savedAgentName, str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type PacksHandlerDeps = Pick<HandlerDeps, 'packs'>

function packsOf(d: Pick<HandlerDeps, 'packs'>): NonNullable<HandlerDeps['packs']> {
  if (!d.packs) throw new Error('Agent packs are not available')
  return d.packs
}

/** The packs:* RPC methods: agent pack export and install (the upload itself is an HTTP route). */
export function createPacksHandlers(d: PacksHandlerDeps): AreaHandlers {
  return {
    'packs:exportPlan': async (agent) => packsOf(d).exportPlan(savedAgentName(agent)),
    'packs:exportPreview': async (req) => {
      const r = parseExportRequest(req)
      if (r === null) throw new TypeError('Bad export options')
      return packsOf(d).exportPreview(r)
    },
    'packs:install': async (token, choices) => {
      const svc = packsOf(d)
      const t = str(token, 'token')
      // The shape is checked against the staged pack's ids before anything reads it (the rules below throw on a name they do not know).
      const parsed = svc.choicesFor(t, choices)
      if (parsed === 'expired') return { ok: false, error: PACK_TEXT.expired }
      if (parsed === null) throw new TypeError('Bad pack choices')
      return svc.install(t, parsed)
    },
    'packs:discard': async (token) => {
      packsOf(d).discard(str(token, 'token'))
    }
  }
}

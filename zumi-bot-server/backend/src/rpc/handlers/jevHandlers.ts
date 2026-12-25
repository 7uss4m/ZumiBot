import { isUserOnlyAgent } from '@zumibot/shared/engine'
import { JEV_KEY_MAX, SUGGEST_MIN_CHARS, type JevSwitches } from '@zumibot/shared/jev'
import { bool, str } from '../args'
import type { HandlerContext } from './context'
import type { AreaHandlers, HandlerDeps } from './deps'

export type JevHandlerDeps = Pick<HandlerDeps, 'agents' | 'jev'>

// Errors never quote the key: a mistyped one is still mostly the secret.
function jevKey(v: unknown): string | null {
  if (v === null) return null
  if (typeof v !== 'string') throw new TypeError('key must be a string or null')
  const key = v.trim()
  if (!key) throw new TypeError('key must not be empty')
  if (key.length > JEV_KEY_MAX || /\s/.test(key)) throw new TypeError('That does not look like an OpenRouter key')
  return key
}

const JEV_SWITCHES: readonly (keyof JevSwitches)[] = ['enabled', 'moderator', 'approvalRisk', 'agentSuggest']

function jevSwitches(v: unknown): Partial<JevSwitches> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new TypeError('switches must be an object')
  const out: Partial<JevSwitches> = {}
  for (const [k, x] of Object.entries(v)) {
    if (!(JEV_SWITCHES as readonly string[]).includes(k)) throw new TypeError(`${k} is not a Jev switch`)
    out[k as keyof JevSwitches] = bool(x, k)
  }
  return out
}

/** The jev:* RPC methods: Jev's key, switches and agent suggestions. */
export function createJevHandlers(d: JevHandlerDeps, ctx: Pick<HandlerContext, 'caps'>): AreaHandlers {
  const { agents } = d
  const { caps } = ctx
  return {
    'jev:status': async () => d.jev.store.status(),
    'jev:setKey': async (key) => d.jev.store.setKey(jevKey(key)),
    'jev:setSwitches': async (patch) => d.jev.store.setSwitches(jevSwitches(patch)),
    'jev:check': async () => d.jev.check(),
    'jev:suggestAgent': async (text) => {
      const t = str(text, 'text').trim()
      if (t.length < SUGGEST_MIN_CHARS) return null
      // A remote agent is only ever the user's own pick: a suggestion would put one a click away from a message it should not get.
      const usable = (await agents.list()).filter((a) => a.error === null && !isUserOnlyAgent(a, caps))
      return d.jev.suggestAgent(
        t,
        usable.map((a) => ({ name: a.name, description: a.description }))
      )
    }
  }
}

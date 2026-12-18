/** Host side of `window.zumi` for a shared app: same message shapes as the app's own bridge host, minus every power. */
import { MINIAPP_CHANNEL } from './miniApps'

export interface ShareHostDeps {
  nonce: string
  post(msg: unknown): void
  data(): { value: unknown; updatedAt: number } | null
}

export const SHARE_REFUSED = 'Not available in a shared app'
const REFUSED = ['readFile', 'sendPrompt', 'runWorkflow', 'ask']

function asObject(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

export function createShareHost(d: ShareHostDeps) {
  let state: Record<string, unknown> = {}
  const ok = (id: unknown, result: unknown): void => d.post({ channel: MINIAPP_CHANNEL, nonce: d.nonce, id, ok: true, result })
  const fail = (id: unknown, error: string): void => d.post({ channel: MINIAPP_CHANNEL, nonce: d.nonce, id, ok: false, error })

  return {
    onPortMessage(msg: unknown): void {
      const m = asObject(msg)
      if (m.channel !== MINIAPP_CHANNEL || m.nonce !== d.nonce) return
      if (m.type === 'error' || m.type === 'resize') return
      if (m.id === undefined || m.id === null) return
      const params = asObject(m.params)
      const method = m.method
      if (method === 'data.get') return ok(m.id, d.data())
      if (method === 'state.get') {
        const key = params.key
        if (typeof key !== 'string') return ok(m.id, { ...state })
        return ok(m.id, Object.prototype.hasOwnProperty.call(state, key) ? state[key] : undefined)
      }
      if (method === 'state.set') {
        if (typeof params.key === 'string') {
          if (params.value === undefined) delete state[params.key]
          else state[params.key] = params.value
        } else state = { ...asObject(params.state) }
        return ok(m.id, true)
      }
      if (typeof method === 'string' && REFUSED.includes(method)) return fail(m.id, SHARE_REFUSED)
      fail(m.id, 'Bridge request rejected')
    },
    pushData(): void {
      d.post({ channel: MINIAPP_CHANNEL, nonce: d.nonce, type: 'zumi:data', data: d.data() })
    }
  }
}

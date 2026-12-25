import { toString } from 'qrcode'
import { PREVIEW_PUBLIC_TTLS, type PublicTtl } from '@zumibot/shared/preview'
import { passwordProblem } from '../../auth/password'
import type { PreviewService } from '../../core/previews/previewService'
import type { ConnHandlers } from '../hub'
import { str } from '../args'

export interface PreviewsHandlerDeps {
  service: Pick<PreviewService, 'list' | 'listStatus' | 'makePublic' | 'previewOrigin' | 'enterCode' | 'revoke'>
  chat(id: string): Promise<{ embed?: unknown } | null>
  previewChat(id: string): string | null
}

export function createPreviewsHandlers(d: PreviewsHandlerDeps): ConnHandlers {
  const args = (v: unknown): Record<string, unknown> => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new TypeError('Invalid preview arguments')
    return v as Record<string, unknown>
  }
  const allowed = async (id: string | null): Promise<string> => {
    const chat = id ? await d.chat(id) : null
    if (!chat || chat.embed) throw new Error('Preview not available')
    return id!
  }
  const target = async (v: Record<string, unknown>): Promise<string> => {
    const id = str(v.id, 'id')
    if (!/^pv_[0-9a-f]{10}$/.test(id)) throw new TypeError('Invalid preview id')
    await allowed(d.previewChat(id))
    return id
  }
  return {
    'previews:list': async (_conn, v) => d.service.listStatus(await allowed(str(args(v).chatId, 'chatId'))),
    'previews:enter': async (conn, v) => {
      const id = await target(args(v))
      const origin = d.service.previewOrigin(id)
      if (!origin) throw new Error('Preview not available')
      return { url: `${origin}/__zumi/enter?code=${encodeURIComponent(d.service.enterCode(id, true, conn.sessionKey))}` }
    },
    'previews:makePublic': async (_conn, v) => {
      const a = args(v)
      const id = await target(a)
      if (!PREVIEW_PUBLIC_TTLS.includes(a.ttl as PublicTtl)) throw new TypeError('Invalid preview ttl')
      if (a.ack !== true) throw new TypeError('Public preview acknowledgement required')
      if (a.password !== undefined && typeof a.password !== 'string') throw new TypeError('Invalid preview password')
      const password = (a.password as string | undefined) || null
      const problem = password ? passwordProblem(password) : null
      if (problem) throw new TypeError(problem)
      return d.service.makePublic(id, a.ttl as PublicTtl, password)
    },
    'previews:revoke': async (_conn, v) => {
      const a = args(v)
      const id = await target(a)
      const linkId = str(a.linkId, 'linkId')
      if (!/^pl_[0-9a-f]{12}$/.test(linkId)) throw new TypeError('Invalid preview link id')
      d.service.revoke(id, linkId)
    },
    'previews:qr': async (_conn, v) => {
      const id = await target(args(v))
      const chat = d.previewChat(id)!
      const url = d.service.list(chat).find((p) => p.id === id)?.url
      if (!url) throw new Error('Preview not available')
      return { svg: await toString(url, { type: 'svg' }) }
    }
  }
}

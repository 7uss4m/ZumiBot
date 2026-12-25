import { WEB_PICK_ROUTE, WEB_PICK_V, type WebPickOpen } from '@zumibot/shared/webPick'

// The Chrome extension's calls to the paired server: a bearer token, never a cookie.

export type WebPickFailure = 'revoked' | 'version' | 'unreachable' | 'busy' | 'refused'
export class WebPickCallError extends Error {
  constructor(
    readonly kind: WebPickFailure,
    message: string
  ) {
    super(message)
  }
}
const TEXT: Record<WebPickFailure, string> = {
  revoked: 'This browser is no longer connected. Connect it again with a new code.',
  version: 'The extension and your ZumiBot server are different versions. Download the extension again from Settings.',
  unreachable: 'Your ZumiBot server cannot be reached. Check that it is running, then try again.',
  busy: 'Too many attempts. Wait a minute, then try again.',
  refused: 'Something went wrong. Try again.'
}
const TIMEOUT_MS = 20_000

export interface WebPickServer {
  origin: string
  token: string
}

async function call(origin: string, path: string, init: RequestInit): Promise<unknown> {
  let res: Response
  try {
    // No redirects: a sign-in proxy in front of the server must not be handed the token or taken for an answer.
    res = await fetch(origin + WEB_PICK_ROUTE + path, {
      ...init,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS)
    })
  } catch {
    throw new WebPickCallError('unreachable', TEXT.unreachable)
  }
  const body = (await res.json().catch(() => null)) as { v?: unknown; error?: unknown } | null
  if (res.status === 401) throw new WebPickCallError('revoked', TEXT.revoked)
  // A 404 is a server from before this feature.
  if (res.status === 409 || res.status === 404) throw new WebPickCallError('version', TEXT.version)
  if (res.status === 429) throw new WebPickCallError('busy', TEXT.busy)
  if (res.status === 422 && typeof body?.error === 'string') throw new WebPickCallError('refused', body.error)
  if (!res.ok)
    throw new WebPickCallError(
      res.status >= 502 && res.status <= 504 ? 'unreachable' : 'refused',
      res.status >= 502 && res.status <= 504 ? TEXT.unreachable : TEXT.refused
    )
  if (body?.v !== WEB_PICK_V) throw new WebPickCallError('version', TEXT.version)
  return body
}
const headers = (token?: string): Record<string, string> => ({
  'Content-Type': 'application/json',
  ...(token ? { Authorization: `Bearer ${token}` } : {})
})

export async function pairWith(origin: string, secret: string, name: string): Promise<WebPickServer> {
  try {
    const body = await call(origin, 'pair', { method: 'POST', headers: headers(), body: JSON.stringify({ v: WEB_PICK_V, secret, name }) })
    return { origin, token: (body as { token: string }).token }
  } catch (e) {
    if (e instanceof WebPickCallError && e.kind === 'revoked')
      throw new WebPickCallError('refused', 'That code was used or has expired. Make a new one in Settings.')
    throw e
  }
}
/** A code the framed panel page trades for its own session. */
export const openPanel = async (s: WebPickServer): Promise<string> =>
  ((await call(s.origin, 'open', { method: 'POST', headers: headers(s.token) })) as WebPickOpen).code
export const unpair = async (s: WebPickServer): Promise<void> => {
  await call(s.origin, 'unpair', { method: 'POST', headers: headers(s.token) })
}

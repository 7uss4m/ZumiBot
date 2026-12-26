import { readFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { WEB_PICK_BUILD_FILE, WEB_PICK_V, checkWebPickPair, type WebPickOpen } from '@zumibot/shared/webPick'
import { clientIp } from '../auth/guard'
import type { Limiter } from '../auth/rateLimit'
import type { PanelAccess } from '../core/webpick/panelAccess'
import type { WebPickStore } from '../core/webpick/webPickStore'
import { readBody } from './body'
import { sendJson } from './headers'

export interface WebPickHandlerDeps {
  store: Pick<WebPickStore, 'redeem' | 'byToken' | 'remove'>
  access: Pick<PanelAccess, 'code'>
  /** Its own instance, never the login one. */
  limiter: Limiter
  webDir: string
}

const BEARER = /^Bearer ([A-Za-z0-9_-]{43})$/
const PAIR_BYTES = 4096

/** Which build of the extension Settings offers. Undefined when the web app was built without it: the panel still opens. */
async function offeredBuild(webDir: string): Promise<string | undefined> {
  try {
    const { build } = JSON.parse(await readFile(join(webDir, WEB_PICK_BUILD_FILE), 'utf8')) as { build?: unknown }
    return typeof build === 'string' ? build : undefined
  } catch {
    return undefined
  }
}

function reply(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  sendJson(res, status, body, { 'Cache-Control': 'no-store', ...extra })
}

/**
 * The routes under `/api/webpick/`, called before the gate: the bearer token is the only auth, with no cookie. A website can make
 * the user's browser call here too, so what a page can send without a preflight is refused before it counts as a failure:
 * otherwise any page could lock the user's own extension out.
 */
export function createWebPickHandler(d: WebPickHandlerDeps): (req: IncomingMessage, res: ServerResponse, path: string) => Promise<void> {
  async function json(req: IncomingMessage, res: ServerResponse, max: number): Promise<unknown> {
    if (Number(req.headers['content-length']) > max) {
      reply(res, 413, { error: 'Too large' }, { Connection: 'close' })
      return undefined
    }
    const raw = await readBody(req, max)
    if (raw === null) {
      reply(res, 413, { error: 'Too large' })
      return undefined
    }
    try {
      return JSON.parse(raw.toString('utf8')) ?? null
    } catch {
      return null
    }
  }
  const version = (v: unknown): boolean => (v as { v?: unknown } | null)?.v === WEB_PICK_V

  return async (req, res, path) => {
    if (/^https?:/i.test(req.headers.origin ?? '')) return reply(res, 403, { error: 'Bad origin' })
    const route = `${req.method} ${path}`
    if (!['POST pair', 'POST open', 'POST unpair'].includes(route)) return reply(res, 404, { error: 'Not found' })
    const pairing = route === 'POST pair'
    const bearer = BEARER.exec(req.headers.authorization ?? '')?.[1]
    if (pairing ? !/^application\/json\b/i.test(req.headers['content-type'] ?? '') : !bearer)
      return reply(res, pairing ? 400 : 401, { error: pairing ? 'Bad request' : 'Unauthorized' })
    const ip = clientIp(req)
    const { allowed, retryAfterMs } = d.limiter.check(ip)
    if (!allowed) return reply(res, 429, { error: 'Too many' }, { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) })

    if (pairing) {
      const raw = await json(req, res, PAIR_BYTES)
      if (raw === undefined) return
      if (raw !== null && !version(raw)) return reply(res, 409, { v: WEB_PICK_V })
      const body = checkWebPickPair(raw)
      const out = body && (await d.store.redeem(body.secret, body.name))
      if (!out) {
        d.limiter.fail(ip)
        return reply(res, 401, { error: 'Unauthorized' })
      }
      return reply(res, 200, { v: WEB_PICK_V, token: out.token })
    }

    const browser = await d.store.byToken(bearer!)
    if (!browser) {
      d.limiter.fail(ip)
      return reply(res, 401, { error: 'Unauthorized' })
    }
    if (route === 'POST unpair') {
      await d.store.remove(browser.id)
      return reply(res, 200, { v: WEB_PICK_V })
    }
    const opened: WebPickOpen = { v: WEB_PICK_V, code: d.access.code(browser.id), build: await offeredBuild(d.webDir) }
    return reply(res, 200, opened)
  }
}

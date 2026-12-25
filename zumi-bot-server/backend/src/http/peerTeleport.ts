import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  checkCommitBody,
  checkFacts,
  checkPackBody,
  isProblem,
  TELEPORT_CAPS,
  TELEPORT_PROBLEMS,
  TELEPORT_V,
  type TransferState
} from '@zumibot/shared/teleport'
import { TeleportError, teleportError } from '../core/teleport/courier'
import { BusyError, type TeleportOwner } from '../core/teleport/owner'
import type { InboundPeer } from '../core/peers/peerStore'
import { readBody } from './body'

type Reply = (status: number, body: unknown) => void

const ID = /^[A-Za-z0-9-]{1,64}$/
// A check names up to 2 000 commits.
const JSON_MAX = 512 * 1024
const notFound = { error: 'Not found' }
const badRequest = { error: 'Bad request' }

const natural = (s: string | null): number => (s !== null && /^\d{1,15}$/.test(s) ? Number(s) : -1)

/**
 * `/api/peer/teleport/…` (docs/architecture/teleport.md), behind the peer handler's token check and budget. Errors are fixed
 * bodies: a problem crosses as its key, never as a message that could name a path.
 */
export function createPeerTeleport(d: { owner(): TeleportOwner | null; ready(): boolean; log(line: string): void }) {
  return async (req: IncomingMessage, res: ServerResponse, peer: InboundPeer, path: string, reply: Reply): Promise<void> => {
    const owner = d.owner()
    // Starting: no answer yet, so the caller asks again.
    if (!owner || !d.ready()) return reply(503, { error: 'Server error' })
    if (!peer.mine || !peer.teleport) return reply(403, { error: 'Not allowed' })
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.searchParams.get('v') !== String(TELEPORT_V)) return reply(409, { v: TELEPORT_V })
    const method = (req.method ?? 'GET').toUpperCase()
    const parts = path.split('/')
    const gone = new AbortController()
    res.on('close', () => gone.abort())
    const wait = natural(url.searchParams.get('wait'))

    const body = async (): Promise<Record<string, unknown> | null> => {
      const raw = await readBody(req, JSON_MAX)
      if (!raw) return null
      try {
        const x: unknown = JSON.parse(raw.toString('utf8'))
        return x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null
      } catch {
        return null
      }
    }
    const told = (s: TransferState | null): void => (s ? reply(200, s) : reply(404, notFound))

    try {
      if (parts.length === 1 && method === 'POST' && parts[0] === 'check') {
        const b = await body()
        const facts = b && checkFacts(b.facts)
        const chatId = b?.chatId
        const folder = b?.folder ?? null
        if (!b || !facts || typeof chatId !== 'string' || !ID.test(chatId)) return reply(400, badRequest)
        if (folder !== null && (typeof folder !== 'string' || folder.length > 4096 || folder.includes('\0'))) return reply(400, badRequest)
        return reply(200, { v: TELEPORT_V, ...(await owner.check(chatId, facts, folder)) })
      }
      if (parts.length === 1 && method === 'POST' && parts[0] === 'facts') {
        const chatId = (await body())?.chatId
        if (typeof chatId !== 'string' || !ID.test(chatId)) return reply(400, badRequest)
        return reply(200, { v: TELEPORT_V, ...(await owner.facts(peer, chatId)) })
      }
      if (parts.length === 1 && method === 'POST' && parts[0] === 'pack') {
        const b = checkPackBody(await body())
        return b ? told(await owner.pack(peer, b)) : reply(400, badRequest)
      }
      if (parts.length === 1 && method === 'GET' && parts[0] === 'offers')
        return reply(200, { v: TELEPORT_V, offers: await owner.offers(peer, wait, gone.signal) })
      const [id = '', verb] = parts
      if (parts.length === 3 && id === 'offers' && parts[2] === 'problem' && method === 'POST') {
        const problem = (await body())?.problem
        if (!isProblem(problem) || !ID.test(verb!)) return reply(400, badRequest)
        await owner.refused(peer, verb!, problem)
        return reply(200, { v: TELEPORT_V })
      }
      if (parts.length > 2 || !ID.test(id)) return reply(404, notFound)
      if (verb === undefined && method === 'GET') return told(await owner.poll(peer, id, wait, gone.signal))
      if (verb === undefined && method === 'DELETE') return reply(200, await owner.cancel(peer, id))
      if (verb === 'commit' && method === 'POST') {
        const b = checkCommitBody(await body())
        return b ? told(await owner.commit(peer, id, b)) : reply(400, badRequest)
      }
      if (verb === 'claim' && method === 'POST') return told(await owner.claim(peer, id))
      if (verb === 'ack' && method === 'POST') return told(await owner.ack(peer, id))
      if (verb === 'part' && method === 'PUT') {
        const q = {
          chatId: url.searchParams.get('chat') ?? '',
          offset: natural(url.searchParams.get('offset')),
          size: natural(url.searchParams.get('size'))
        }
        if (q.offset < 0 || q.size < 0 || !ID.test(q.chatId)) return reply(400, badRequest)
        const piece = await readBody(req, TELEPORT_CAPS.partBytes)
        if (!piece) return reply(413, { error: 'Too large' })
        const r = await owner.part(peer, id, q, piece)
        return r ? reply(r.ok ? 200 : 409, { size: r.size }) : reply(404, notFound)
      }
      if (verb === 'part' && method === 'GET') {
        const offset = natural(url.searchParams.get('offset'))
        if (offset < 0) return reply(400, badRequest)
        const piece = await owner.piece(peer, id, offset)
        if (!piece) return reply(404, notFound)
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': piece.byteLength,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        })
        res.end(piece)
        return
      }
      return reply(404, notFound)
    } catch (e) {
      if (e instanceof BusyError) return reply(429, { error: 'Too many' })
      const known = e instanceof TeleportError ? e : teleportError(e, d.log)
      return reply(422, { problem: known.problem in TELEPORT_PROBLEMS ? known.problem : 'failed' })
    }
  }
}

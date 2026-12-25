import { TODO_FILES } from '@zumibot/shared/todos'
import type { BrowserFiles } from '../core/browser/browserFiles'
import { AUDIT_EXPORT_ROUTE, handleAuditExport, type AuditExportSource } from './auditExport'
import { serveBrowserFile } from './browserFiles'
import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer } from 'ws'
import type { AttachmentStore } from '../core/attachments/attachmentStore'
import type { Hub } from '../rpc/hub'
import type { BrowserHub } from './browserSocket'
import { DESKTOP_FRAME_BYTES, type DesktopHub } from './desktopSocket'
import { PREVIEW_ENDED_TEXT, parsePreviewHost, type PreviewHostConfig } from '@zumibot/shared/preview'
import type { PreviewService } from '../core/previews/previewService'
import { serveTlsAsk, servePreview, upgradePreview } from './preview'
import { SHARED_PARAM, SHARE_TARGET_PATH, chatIdFromPath, loginPath } from '@zumibot/shared/appPaths'
import { CLOSE_SIGNED_OUT } from '@zumibot/shared/rpc'
import { MINIAPP_FRAME_PATH } from '@zumibot/shared/miniApps'
import type { SnapshotStore } from '../core/files/snapshotStore'
import { parseAttachmentPath, serveAttachment } from './attachments'
import { parseShotPath, serveShot } from './browserShots'
import { parseFilePath, serveSnapshot } from './files'
import { parseMediaPath, serveMedia, type MediaSource } from './media'
import { parseProofPath, serveProof, type ProofSource } from './proofs'
import { parseExportPath, serveExport, type ExportSource } from './export'
import { serveShare, type ShareSource } from './share'
import { guestUpgrade, serveGuest, type GuestRoutes } from './guest'
import { GUEST_WS } from '@zumibot/shared/invite'
import { parseSharePath, SHARE_ROUTE } from '@zumibot/shared/share'
import { handlePackStage, servePackExport, type PackExportSource, type PackStageSource } from './packs'
import { applySecurityHeaders, sendJson } from './headers'
import { serveMiniAppFrame } from './miniAppFrame'
import { serveMiniAppShare, type MiniAppShareSource } from './miniAppShare'
import { createLimiter } from '../auth/rateLimit'
import { MINIAPP_SHARE_ROUTE, parseMiniAppSharePath } from '@zumibot/shared/miniAppShare'
import { PUBLIC_FILES, serveStatic } from './static'
import { handleStage } from './upload'
import { handleScreenFrame, parseScreenPath, type ScreenFrames } from './screenUpload'
import { handleTranscribe, type VoiceRoute } from './voice'
import { handleSpeak, type SpeechRoute } from './speech'
import { SPEECH_ROUTE, VOICE_ROUTE } from '@zumibot/shared/voice'
import { WEB_PICK_ROUTE } from '@zumibot/shared/webPick'
import { PANEL_WS } from '@zumibot/shared/webPanel'
import { panelMayCall, panelSession, panelUpgrade, servePanel, type PanelRoutes } from './panel'
import { PACK_EXPORT_ROUTE, PACK_STAGE_ROUTE } from '@zumibot/shared/agentPack'
import { BACKUP_DOWNLOAD_ROUTE, BACKUP_STATUS_ROUTE, RESTORE_UPLOAD_ROUTE } from '@zumibot/shared/backup'
import { handleRestoreUpload, serveBackup, serveBackupStatus, type BackupRoutes } from './backup'

export interface Gate {
  authorize(req: IncomingMessage): Promise<boolean>
  // upgrade: the WebSocket handshake, which is a GET but must always carry our Origin.
  originOk(req: IncomingMessage, opts?: { upgrade?: boolean }): Promise<boolean>
  // Auth routes (/login, /api/login...); true = handled.
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>
}

export interface AppServerOptions {
  gate: Gate
  hub: Hub
  browserHub?: BrowserHub
  desktopHub?: DesktopHub
  browserFiles?: BrowserFiles
  attachments: AttachmentStore
  /** A card's file from the hub, while it holds this server's board (docs/architecture/hub.md); null: serve the local one. */
  hubCardFile?(id: string): Promise<{ bytes: Buffer; type: string } | null> | null
  // Whole-file copies of the files panel: absent = the path is a plain 404.
  snapshots?: Pick<SnapshotStore, 'pathOf'>
  // Point-and-tell shots (the pick service): absent = the path is a plain 404.
  pickShots?: { shotPath(chatId: string, name: string): Promise<string | null> }
  webDir: string
  sessionKey(req: IncomingMessage): string
  // Webhook calls: authenticated by the routine's own secret header, not by a session.
  hooks?: (req: IncomingMessage, res: ServerResponse, id: string) => Promise<void>
  // Peer asks (/api/peer/*): another server calls with a bearer token and no cookie; the handler checks the token itself.
  peer?: (req: IncomingMessage, res: ServerResponse, path: string) => Promise<void>
  // The side panel of the user's own Chrome (/panel*, /panel/ws), served on its own cookie: absent = these paths go through the gate like any page.
  panel?: PanelRoutes
  // The Chrome extension's own calls (/api/webpick/*): the extension calls with a bearer token and no cookie; the handler checks it itself.
  webPick?: (req: IncomingMessage, res: ServerResponse, path: string) => Promise<void>
  // Website embeds (/embed.js, /api/embed/*): visitors of other sites call with no cookie; the handler checks the key and Origin itself, and gets the whole path.
  embed?: (req: IncomingMessage, res: ServerResponse, path: string) => Promise<void>
  // Dictation: absent = the path is a plain 404.
  voice?: VoiceRoute
  speech?: SpeechRoute
  // Chat export downloads: absent = the path is a plain 404.
  exports?: ExportSource
  // Share links' pages, served without a session (the token is the key): absent = the path goes through the gate like any page.
  shares?: ShareSource
  // Live Mini-App share links (/share/app/<token>): same idea, with its own per-IP throttle for bad tokens.
  miniAppShares?: MiniAppShareSource
  // Invite links, the guest page and /guest/ws, served on the guest cookie and not the owner's session: absent = these paths go through the gate like any page.
  guests?: GuestRoutes
  // Settings › Audit log's export (POST, filter in the body): absent = the path is a plain 404.
  audit?: AuditExportSource
  // Agent pack downloads (GET) and uploads for review (POST): absent = the paths are a plain 404.
  packs?: PackExportSource & PackStageSource
  // Share-your-screen frames (POST, raw PNG or JPEG): absent = the path is a plain 404.
  screen?: ScreenFrames
  // Videos and audio a reply names, from the chat's folder: absent = the path is a plain 404.
  media?: MediaSource
  // A task card's proof clip and pictures (proof-reel.md): absent = the path is a plain 404.
  proofs?: ProofSource
  // Settings › Backup: the download, a restore's upload pieces and its status: absent = the paths are a plain 404.
  backup?: BackupRoutes
  // Live preview links: a request whose Host names a preview goes to its proxy before anything else, and /preview/<id> is a gated redirect to it. Absent = none of it exists.
  previews?: { cfg: PreviewHostConfig; service: PreviewService; secure: boolean }
}

const endedPlain = (res: ServerResponse): void => {
  res
    .writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' })
    .end(PREVIEW_ENDED_TEXT)
}

const PREVIEW_PATH = /^\/preview\/(pv_[0-9a-f]{10})$/
const TLS_ASK_PATH = '/__zumi/tls-ask'

const PEER_PREFIX = '/api/peer/'
const EMBED_SCRIPT = '/embed.js'
const EMBED_PREFIX = '/api/embed/'

export function createAppServer(o: AppServerOptions): http.Server {
  const { gate, hub, attachments } = o
  const browserWss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 })
  // RFB bytes: a 1 MiB clipboard paste with its cut-text header fits one frame; the hub caps JSON requests lower.
  const desktopWss = new WebSocketServer({ noServer: true, maxPayload: DESKTOP_FRAME_BYTES })
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 })
  // Guests send text only, so their frames stay small.
  const guestWss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 })
  // One picked element with its picture (3 MiB, a third more as base64) fits a frame.
  const panelWss = new WebSocketServer({ noServer: true, maxPayload: 6 * 1024 * 1024 })

  const miniAppShareLimiter = createLimiter({ now: Date.now })
  // Bad public-link tokens and passwords, counted per IP apart from the sign-in limiter.
  const previewLimiter = createLimiter({ now: Date.now })

  const previewHost = (req: IncomingMessage) => (o.previews ? parsePreviewHost(String(req.headers.host ?? ''), o.previews.cfg) : null)

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // First of all, so a preview's own origin never meets ZumiBot's headers, cookies or gate.
    const pv = previewHost(req)
    if (pv && o.previews) {
      if (pv.kind === 'previewOther') return endedPlain(res)
      return servePreview(req, res, { previews: o.previews.service, host: pv, secure: o.previews.secure, limiter: previewLimiter })
    }
    applySecurityHeaders(res)
    const pathname = (req.url ?? '/').split(/[?#]/)[0]!
    // Before the gate: only the local Caddy asks, and the handler checks that itself.
    if (o.previews && pathname === TLS_ASK_PATH && req.method === 'GET') return serveTlsAsk(req, res, o.previews.service)
    // Before the gate: callers are external services with no cookie, and the handler checks the secret itself.
    if (o.hooks && pathname.startsWith('/hooks/')) {
      let id: string
      try {
        id = decodeURIComponent(pathname.slice(7))
      } catch {
        id = '' // fails the id check, so it answers 401 like any unknown id
      }
      return o.hooks(req, res, id)
    }
    // Before the gate too, and before the origin check: there is no cookie to ride on, so the bearer token is the only auth.
    if (o.peer && pathname.startsWith(PEER_PREFIX)) return o.peer(req, res, pathname.slice(PEER_PREFIX.length))
    if (o.webPick && pathname.startsWith(WEB_PICK_ROUTE)) return o.webPick(req, res, pathname.slice(WEB_PICK_ROUTE.length))
    // Before the gate: a fixed page with no data, loaded by a sandboxed frame.
    if (pathname === MINIAPP_FRAME_PATH) return serveMiniAppFrame(req, res)
    // Before the gate as well: the visitors of a customer's site have no ZumiBot session, the embed's key and Origin are the only checks.
    if (o.embed && (pathname === EMBED_SCRIPT || pathname.startsWith(EMBED_PREFIX))) return o.embed(req, res, pathname)
    if (PUBLIC_FILES.has(pathname) && (req.method === 'GET' || req.method === 'HEAD'))
      return serveStatic(req, res, o.webDir, { fallback: false })
    // Before the gate: if no service worker caught a Web Share Target POST (first share after update, or evicted storage),
    // skip the body and bounce to `/` — the shared item is lost, but the user lands in the app instead of an error.
    if (pathname === SHARE_TARGET_PATH && req.method === 'POST') {
      res.writeHead(303, { Location: '/', 'Content-Length': 0 })
      res.end()
      return
    }
    // Before the /share/ branch, which would claim these paths.
    if (o.miniAppShares && pathname.startsWith(MINIAPP_SHARE_ROUTE))
      return serveMiniAppShare(req, res, o.miniAppShares, parseMiniAppSharePath(pathname), miniAppShareLimiter)
    // Before the gate: whoever holds the link reads the page, with no session. Any /share/ path ends here, so a bad token is a 404, never a sign-in page.
    if (o.shares && pathname.startsWith(SHARE_ROUTE)) {
      const token = parseSharePath(pathname)
      return serveShare(req, res, token === null ? { page: async () => null } : o.shares, token ?? '')
    }
    // Before the gate too: a guest cookie is not a session, so it opens these paths and no owner route.
    if (o.guests && (await serveGuest(req, res, o.guests, pathname))) return
    // And the side panel's: its cookie opens the panel page and the bundle's files here, and a few chat files below.
    if (o.panel && (await servePanel(req, res, o.panel, pathname))) return
    if (await gate.handle(req, res)) return
    const method = req.method ?? 'GET'
    const isApi = pathname.startsWith('/api/')
    if (!(await gate.authorize(req)) && !(o.panel && panelMayCall(method, pathname) && panelSession(req, o.panel) !== null)) {
      if (isApi || (method !== 'GET' && method !== 'HEAD')) return sendJson(res, 401, { error: 'Unauthorized' })
      // A chat (or its popout) or a pending Web Share Target (`/?shared=...`) comes back to itself after sign-in; the rest to the root.
      const raw = (req.url ?? '/').split('#')[0]!
      const q = raw.indexOf('?')
      const isSharedRoot = pathname === '/' && q !== -1 && new URLSearchParams(raw.slice(q + 1)).has(SHARED_PARAM)
      const here = chatIdFromPath(pathname) !== null || isSharedRoot || (o.previews && PREVIEW_PATH.test(pathname)) ? raw : null
      res.writeHead(302, { Location: loginPath(here), 'Content-Length': 0 })
      res.end()
      return
    }
    // Cookies ride along on cross-site writes, so every state-changing request must come from our own origin.
    if (method !== 'GET' && method !== 'HEAD' && !(await gate.originOk(req))) return sendJson(res, 403, { error: 'Bad origin' })
    const pvLink = o.previews && method === 'GET' ? PREVIEW_PATH.exec(pathname) : null
    if (pvLink) return previewRedirect(req, res, pvLink[1]!)
    if (isApi) {
      if (o.browserFiles && pathname.startsWith('/api/browser/files/'))
        return serveBrowserFile(req, res, o.browserFiles, o.browserHub, o.sessionKey(req), pathname)
      if (pathname === '/api/attachments/stage') {
        if (method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' })
        return handleStage(req, res, attachments)
      }
      const screen = o.screen ? parseScreenPath(pathname) : null
      if (screen) {
        if (method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' })
        return handleScreenFrame(req, res, o.screen!, screen)
      }
      if (pathname === VOICE_ROUTE && o.voice) return handleTranscribe(req, res, o.voice)
      if (pathname === SPEECH_ROUTE && o.speech) return handleSpeak(req, res, o.speech)
      if (pathname === AUDIT_EXPORT_ROUTE && o.audit) return handleAuditExport(req, res, o.audit, Date.now())
      if (pathname === PACK_EXPORT_ROUTE && o.packs) {
        if (method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' }, { Allow: 'GET' })
        return servePackExport(req, res, o.packs)
      }
      if (pathname === PACK_STAGE_ROUTE && o.packs) return handlePackStage(req, res, o.packs)
      if (o.backup) {
        if (pathname === BACKUP_DOWNLOAD_ROUTE) return serveBackup(req, res, o.backup)
        if (pathname === RESTORE_UPLOAD_ROUTE) return handleRestoreUpload(req, res, o.backup)
        if (pathname === BACKUP_STATUS_ROUTE) return serveBackupStatus(req, res, o.backup)
      }
      const parsed = parseAttachmentPath(pathname)
      if (parsed && (method === 'GET' || method === 'HEAD')) {
        const fromHub = parsed.chatId === TODO_FILES ? o.hubCardFile?.(parsed.id) : null
        if (fromHub) {
          const got = await fromHub.catch(() => null)
          if (!got) return sendJson(res, 404, { error: 'Not found' })
          // Only the image types a card shows inline; anything else downloads.
          const inline = /^image\/(png|jpeg|gif|webp)$/.test(got.type)
          res.writeHead(200, {
            'Content-Type': inline ? got.type : 'application/octet-stream',
            'Content-Length': got.bytes.length,
            'Cache-Control': 'private, no-cache',
            'X-Content-Type-Options': 'nosniff',
            ...(inline ? {} : { 'Content-Disposition': 'attachment' })
          })
          return void res.end(method === 'HEAD' ? undefined : got.bytes)
        }
        const download = new URL(req.url ?? '/', 'http://localhost').searchParams.get('download') === '1'
        return serveAttachment(req, res, attachments, parsed, download)
      }
      const file = o.snapshots ? parseFilePath(pathname) : null
      if (file && (method === 'GET' || method === 'HEAD')) {
        return serveSnapshot(req, res, o.snapshots!, file, new URL(req.url ?? '/', 'http://localhost').searchParams.get('download'))
      }
      const shot = o.pickShots ? parseShotPath(pathname) : null
      if (shot && (method === 'GET' || method === 'HEAD')) return serveShot(req, res, o.pickShots!, shot)
      const media = o.media ? parseMediaPath(pathname) : null
      if (media !== null && (method === 'GET' || method === 'HEAD')) return serveMedia(req, res, o.media!, media)
      const proof = o.proofs ? parseProofPath(pathname) : null
      if (proof !== null && (method === 'GET' || method === 'HEAD')) return serveProof(req, res, o.proofs!, proof)
      const exported = o.exports ? parseExportPath(pathname) : null
      if (exported !== null && (method === 'GET' || method === 'HEAD')) return serveExport(req, res, o.exports!, exported)
      return sendJson(res, 404, { error: 'Not found' })
    }
    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Length': 0 })
      res.end()
      return
    }
    return serveStatic(req, res, o.webDir)
  }

  function previewRedirect(req: IncomingMessage, res: ServerResponse, id: string): void {
    const { service } = o.previews!
    const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }
    try {
      const origin = service.previewOrigin(id)
      // The code is in Location, so it is minted last: a preview with nowhere to go gets none.
      if (!origin) throw new Error('no origin')
      const code = service.enterCode(id, true, o.sessionKey(req))
      res.writeHead(303, { ...headers, Location: `${origin}/__zumi/enter?code=${encodeURIComponent(code)}` }).end()
    } catch {
      res.writeHead(404, headers).end(PREVIEW_ENDED_TEXT)
    }
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((err) => {
      console.error('request failed:', err instanceof Error ? err.message : err) // message only: never dump headers or bodies
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal error' })
      else res.destroy()
    })
  })

  async function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const pv = previewHost(req)
    if (pv && o.previews) {
      if (pv.kind === 'previewOther') {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
        socket.destroy()
        return
      }
      return upgradePreview(req, socket, head, {
        previews: o.previews.service,
        host: pv,
        secure: o.previews.secure,
        limiter: previewLimiter
      })
    }
    const pathname = (req.url ?? '').split(/[?#]/)[0]
    if (pathname === GUEST_WS && o.guests) return guestUpgrade(req, socket, head, o.guests, guestWss)
    if (pathname === PANEL_WS && o.panel) return panelUpgrade(req, socket, head, o.panel, panelWss)
    const browser = pathname === '/ws/browser' && !!o.browserHub
    const desktop = pathname === '/ws/desktop' && !!o.desktopHub
    if (!browser && !desktop && pathname !== '/ws') {
      socket.destroy()
      return
    }
    const ok = (await gate.authorize(req)) && (await gate.originOk(req, { upgrade: true }))
    // Finish the handshake even when refused: a browser only sees the close code, not an HTTP status.
    const transport = browser ? browserWss : desktop ? desktopWss : wss
    transport.handleUpgrade(req, socket, head, (ws) => {
      if (ok) (browser ? o.browserHub! : desktop ? o.desktopHub! : hub).attach(ws, o.sessionKey(req))
      else ws.close(CLOSE_SIGNED_OUT)
    })
  }

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    upgrade(req, socket, head).catch(() => socket.destroy())
  })

  return server
}

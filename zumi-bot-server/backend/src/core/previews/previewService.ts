import { openTunnelListener } from './tunnelListener'
import type { Tunnel } from './tunnel'
import { createHash, timingSafeEqual } from 'node:crypto'
import type { ProcessInfo } from '@zumibot/shared/processes'
import {
  PREVIEW_LIMITS,
  parsePreviewHost,
  previewSlotsFullText,
  publicExpiry,
  type PreviewHostConfig,
  type PreviewList,
  type PreviewMode,
  type PreviewView,
  type PublicLinkView,
  type PublicTtl
} from '@zumibot/shared/preview'
import { hashPassword, verifyPassword } from '../../auth/password.js'
import type { FoundPort, scanPorts } from './portScan.js'

/*
 * In-memory live previews: which ports a process serves, who may open them (one-time codes and cookies tied to a
 * ZumiBot session, or public links with a token), and the port slots. Nothing here is written to disk, and no secret
 * (code, token, cookie, password) is stored in clear or reaches audit, logs or errors.
 */

export interface Preview {
  id: string
  processId: string
  chatId: string
  port: number
  address: FoundPort['address']
  main: boolean
  label: string
  slot: number | null
  state: 'live' | 'down'
  publicLinks: PublicLink[]
  /** Slot reused from an earlier preview: the first response must clear site data. */
  needsClearSiteData: boolean
}
export interface PublicLink {
  id: string
  label: string | null
  slot: number | null
  tokenHash: string
  createdAt: number
  expiresAt: number
  passwordHash: string | null
  revokedAt: number | null
  needsClearSiteData: boolean
}

export type ParsedHost = ReturnType<typeof parsePreviewHost>
type Timer = unknown

export interface PreviewDeps {
  listen?: typeof openTunnelListener
  /** A function is read on every list, so installing cloudflared shows without a restart. */
  tunnelAvailable?: boolean | (() => boolean)
  openTunnel?(port: number, signal?: AbortSignal, onExit?: () => void): Promise<Tunnel>
  mode: PreviewMode
  domain: string | null
  slots: readonly number[]
  /** The ZumiBot origin, e.g. https://zumibot.example.com */
  origin: string
  scan: typeof scanPorts
  pgidOf(processId: string): number | null
  untilOf(processId: string): number | null
  ownPort: number
  sessionValid(sessionKey: string): Promise<boolean>
  push(chatId: string): void
  audit(rec: { kind: 'preview-public' | 'preview-revoke' | 'preview-lockout'; chatId: string; previewId: string }): void
  now(): number
  random(bytes: number): Buffer
  setTimer(fn: () => void, ms: number): Timer
  clearTimer(t: Timer): void
}

interface Tracked {
  processId: string
  chatId: string
  restarts: number
  startedAt: number
  trackedAt: number
  timer: Timer | null
  inflight: boolean
  /** Bumped on a Restart: a scan of the old group must not be applied. */
  gen: number
  rerun: boolean
}
interface CookieEntry {
  previewId: string
  linkId: string | null
  sessionKey: string | null
  expiresAt: number
}
interface CodeEntry {
  previewId: string
  /** The ZumiBot session that asked; its cookie never reaches the preview host, so it is bound here. */
  sessionKey: string
  expiresAt: number
}

const MAX_DEAD_LINKS = 20
const B32 = 'abcdefghijklmnopqrstuvwxyz234567'
const sha = (s: string): string => createHash('sha256').update(s).digest('hex')

function base32(buf: Buffer, len: number): string {
  let bits = 0
  let acc = 0
  let out = ''
  for (const b of buf) {
    acc = (acc << 8) | b
    bits += 8
    while (bits >= 5 && out.length < len) {
      out += B32[(acc >>> (bits - 5)) & 31]
      bits -= 5
    }
    acc &= (1 << bits) - 1
  }
  return out
}

export class PreviewService {
  private tunnels = new Map<string, { close(): void }>()
  private previews = new Map<string, Preview>()
  private tracked = new Map<string, Tracked>()
  private cookies = new Map<string, CookieEntry>()
  private upgrades = new Set<{ entry: CookieEntry; close(): void }>()
  private codes = new Map<string, CodeEntry>()
  private slotUsed = new Map<number, number>()
  private slotSeq = 0
  private readonly hostCfg: PreviewHostConfig
  private readonly originHost: string
  private settlers = new Set<() => void>()
  private down = false

  constructor(private readonly d: PreviewDeps) {
    const u = new URL(d.origin)
    this.originHost = u.hostname
    this.hostCfg = {
      domain: d.mode === 'subdomain' ? d.domain : null,
      slots: d.mode === 'port' ? d.slots : [],
      originHost: u.hostname,
      originPort: u.port ? Number(u.port) : null
    }
  }

  // --- process lifecycle ---

  processChanged(p: ProcessInfo): void {
    if (this.down) return
    const tr = this.tracked.get(p.id)
    if (p.state !== 'running') {
      if (tr) this.endProcess(tr)
      return
    }
    if (!tr) {
      const t: Tracked = {
        processId: p.id,
        chatId: p.chatId,
        restarts: p.restarts,
        startedAt: p.startedAt,
        trackedAt: this.d.now(),
        timer: null,
        inflight: false,
        gen: 0,
        rerun: false
      }
      this.tracked.set(p.id, t)
      this.schedule(t)
      void this.scanProcess(t)
      return
    }
    // A Restart keeps the id; its new server may sit on a new port, so look again from the fast cadence.
    if (tr.restarts !== p.restarts || tr.startedAt !== p.startedAt) {
      tr.restarts = p.restarts
      tr.startedAt = p.startedAt
      tr.trackedAt = this.d.now()
      tr.gen++
      // No port is trusted until a scan of the new group confirms it.
      if (this.markDown(tr)) this.d.push(tr.chatId)
      if (tr.timer !== null) this.d.clearTimer(tr.timer)
      this.schedule(tr)
      if (tr.inflight) tr.rerun = true
      else void this.scanProcess(tr)
    }
  }

  /** Give ready output a bounded chance to catch up with port discovery. */
  settle(processId: string, maxMs: number): Promise<void> {
    const tr = this.tracked.get(processId)
    const ready = (): boolean =>
      this.down ||
      this.tracked.get(processId) !== tr ||
      [...this.previews.values()].some((p) => p.processId === processId && p.main && p.state === 'live' && this.viewOf(p).url !== null)
    if (!tr || this.d.mode === 'off' || (this.d.mode === 'port' && this.d.slots.length === 0) || ready() || maxMs <= 0)
      return Promise.resolve()
    return new Promise((resolve) => {
      const finish = (): void => {
        this.d.clearTimer(timer)
        this.settlers.delete(check)
        resolve()
      }
      const check = (): void => {
        if (ready()) finish()
      }
      const timer = this.d.setTimer(finish, maxMs)
      this.settlers.add(check)
      if (tr.inflight) tr.rerun = true
      else void this.scanProcess(tr)
    })
  }

  private checkSettlers(): void {
    for (const check of this.settlers) check()
  }

  private endProcess(tr: Tracked): void {
    if (tr.timer !== null) this.d.clearTimer(tr.timer)
    this.tracked.delete(tr.processId)
    this.checkSettlers()
    const ids = new Set<string>()
    for (const pv of [...this.previews.values()]) {
      if (pv.processId !== tr.processId) continue
      ids.add(pv.id)
      for (const l of pv.publicLinks) this.closeTunnel(l.id)
      this.previews.delete(pv.id)
    }
    for (const [h, c] of this.cookies) if (ids.has(c.previewId)) this.cookies.delete(h)
    for (const [h, c] of this.codes) if (ids.has(c.previewId)) this.codes.delete(h)
    this.closeUpgrades((e) => ids.has(e.previewId))
    this.reallocSlots()
    this.d.push(tr.chatId)
  }

  private schedule(tr: Tracked): void {
    const fast = this.d.now() - tr.trackedAt < PREVIEW_LIMITS.scanFastForMs
    tr.timer = this.d.setTimer(
      () => {
        tr.timer = null
        if (!this.tracked.has(tr.processId) || this.down) return
        this.prune()
        // Never overlap: a slow scan makes the next tick a no-op.
        if (tr.inflight) this.schedule(tr)
        else
          void this.scanProcess(tr).finally(
            () => this.tracked.get(tr.processId) === tr && !this.down && tr.timer === null && this.schedule(tr)
          )
      },
      fast ? PREVIEW_LIMITS.scanFastMs : PREVIEW_LIMITS.scanSlowMs
    )
  }

  private markDown(tr: Tracked): boolean {
    let changed = false
    for (const pv of this.previews.values()) {
      if (pv.processId === tr.processId && pv.state !== 'down') {
        pv.state = 'down'
        changed = true
      }
    }
    return changed
  }

  private async scanProcess(tr: Tracked): Promise<void> {
    if (tr.inflight) return
    const pgid = this.d.pgidOf(tr.processId)
    if (pgid === null) {
      if (this.markDown(tr)) this.d.push(tr.chatId)
      return
    }
    const gen = tr.gen
    const exclude = new Set<number>([this.d.ownPort])
    for (const pv of this.previews.values()) if (pv.processId !== tr.processId) exclude.add(pv.port)
    tr.inflight = true
    let found: FoundPort[]
    try {
      found = await this.d.scan(pgid, exclude)
    } catch {
      found = []
    } finally {
      tr.inflight = false
    }
    if (this.down || this.tracked.get(tr.processId) !== tr) return
    if (gen === tr.gen)
      this.apply(
        tr,
        found.filter((f) => !exclude.has(f.port))
      )
    this.checkSettlers()
    if (tr.rerun) {
      tr.rerun = false
      await this.scanProcess(tr)
    }
  }

  private apply(tr: Tracked, found: FoundPort[]): void {
    const mine = [...this.previews.values()].filter((p) => p.processId === tr.processId)
    const byPort = new Map(found.map((f) => [f.port, f]))
    let changed = false
    for (const pv of mine) {
      const f = byPort.get(pv.port)
      if (f) {
        if (pv.state !== 'live' || pv.address !== f.address) changed = true
        pv.state = 'live'
        pv.address = f.address
      } else if (pv.state !== 'down') {
        pv.state = 'down'
        changed = true
      }
    }
    const held = new Set(mine.map((p) => p.port))
    const fresh = found.filter((f) => !held.has(f.port))
    // A down preview follows a new port (a Restart that moved), keeping its label and links.
    for (const pv of mine) {
      if (pv.state !== 'down' || fresh.length === 0) continue
      const f = fresh.shift() as FoundPort
      pv.port = f.port
      pv.address = f.address
      pv.state = 'live'
      changed = true
    }
    for (const f of fresh) {
      if (mine.length >= PREVIEW_LIMITS.perProcess || this.previews.size >= PREVIEW_LIMITS.server) break
      const pv = this.newPreview(tr, f, mine.length === 0)
      mine.push(pv)
      changed = true
    }
    if (changed) this.d.push(tr.chatId)
  }

  private newPreview(tr: Tracked, f: FoundPort, main: boolean): Preview {
    let id: string
    do id = 'pv_' + this.d.random(5).toString('hex')
    while (this.previews.has(id))
    const pv: Preview = {
      id,
      processId: tr.processId,
      chatId: tr.chatId,
      port: f.port,
      address: f.address,
      main,
      label: this.newLabel(),
      slot: null,
      state: 'live',
      publicLinks: [],
      needsClearSiteData: false
    }
    this.previews.set(id, pv)
    this.giveSlot(pv)
    return pv
  }

  // --- labels and slots ---

  private newLabel(): string {
    const used = new Set<string>()
    for (const p of this.previews.values()) {
      used.add(p.label)
      for (const l of p.publicLinks) if (l.label) used.add(l.label)
    }
    let label: string
    do label = base32(this.d.random(17), 26)
    while (used.has(label))
    return label
  }

  private heldSlots(): Set<number> {
    const s = new Set<number>()
    for (const p of this.previews.values()) {
      if (p.slot !== null) s.add(p.slot)
      for (const l of p.publicLinks) if (l.slot !== null && this.linkLive(l)) s.add(l.slot)
    }
    return s
  }

  /** Free slot used least recently; never-used first. */
  private giveSlot(h: { slot: number | null; needsClearSiteData: boolean }): void {
    if (this.d.mode !== 'port') return
    const held = this.heldSlots()
    let best: number | null = null
    let bestUsed = Infinity
    for (const s of this.d.slots) {
      if (held.has(s)) continue
      const u = this.slotUsed.get(s) ?? -1
      if (u < bestUsed) {
        best = s
        bestUsed = u
      }
    }
    if (best === null) return
    h.needsClearSiteData = this.slotUsed.has(best)
    h.slot = best
    this.slotUsed.set(best, ++this.slotSeq)
  }

  private reallocSlots(): void {
    if (this.d.mode !== 'port') return
    for (const p of this.previews.values()) if (p.slot === null) this.giveSlot(p)
    this.checkSettlers()
  }

  /** The response flag is one-shot: the first reply on a reused slot clears the old app's storage. */
  takeClearSiteData(h: { needsClearSiteData: boolean }): boolean {
    const v = h.needsClearSiteData
    h.needsClearSiteData = false
    return v
  }

  // --- views and lookups ---

  private linkLive(l: PublicLink): boolean {
    return l.revokedAt === null && l.expiresAt > this.d.now()
  }

  private linkView(l: PublicLink): PublicLinkView {
    return { id: l.id, createdAt: l.createdAt, expiresAt: l.expiresAt, hasPassword: l.passwordHash !== null, revoked: l.revokedAt !== null }
  }

  private viewOf(p: Preview): PreviewView {
    let url: string | null = null
    if (this.d.mode === 'direct') url = `http://${p.address === '::1' ? '[::1]' : '127.0.0.1'}:${p.port}`
    else if (this.d.mode === 'subdomain' || (this.d.mode === 'port' && p.slot !== null))
      url = `${this.d.origin.replace(/\/$/, '')}/preview/${p.id}`
    return {
      id: p.id,
      processId: p.processId,
      chatId: p.chatId,
      port: p.port,
      main: p.main,
      state: p.state,
      url,
      publicLinks: p.publicLinks.filter((l) => l.revokedAt !== null || l.expiresAt > this.d.now()).map((l) => this.linkView(l))
    }
  }

  chatOf(id: string): string | null {
    return this.previews.get(id)?.chatId ?? null
  }

  listStatus(chatId: string): PreviewList {
    const held = this.d.mode === 'port' ? this.heldSlots() : new Set<number>()
    return {
      mode: this.d.mode,
      publicVia: this.d.mode === 'direct' || this.d.mode === 'off' ? 'tunnel' : 'proxy',
      tunnelAvailable: typeof this.d.tunnelAvailable === 'function' ? this.d.tunnelAvailable() : (this.d.tunnelAvailable ?? false),
      slotsInUse: held.size,
      slotsFree: this.d.mode !== 'port' || this.d.slots.some((slot) => !held.has(slot)),
      previews: this.list(chatId)
    }
  }

  list(chatId: string): PreviewView[] {
    return [...this.previews.values()].filter((p) => p.chatId === chatId).map((p) => this.viewOf(p))
  }

  byHost(h: ParsedHost): { preview: Preview; link: PublicLink | null } | null {
    if (!h || h.kind === 'previewOther') return null
    if (h.kind === 'tunnel') {
      for (const p of this.previews.values()) {
        const link = p.publicLinks.find((l) => l.id === h.linkId && this.linkLive(l))
        if (link) return { preview: p, link }
      }
      return null
    }
    for (const p of this.previews.values()) {
      if (h.kind === 'label' ? p.label === h.label : p.slot === h.slot) return { preview: p, link: null }
      for (const l of p.publicLinks) {
        if (!this.linkLive(l)) continue
        if (h.kind === 'label' ? l.label === h.label : l.slot === h.slot) return { preview: p, link: l }
      }
    }
    return null
  }

  target(previewId: string): FoundPort | null {
    const p = this.previews.get(previewId)
    // Only a port a scan confirmed in the process's group; never one that merely used to be.
    return p && p.state === 'live' ? { port: p.port, address: p.address } : null
  }

  /** Caddy's on-demand TLS ask: only a live private or public label gets a certificate. */
  tlsAsk(host: string): boolean {
    const h = parsePreviewHost(host, this.hostCfg)
    return h?.kind === 'label' && this.byHost(h) !== null
  }

  // --- private access ---

  /** Where this preview's own origin is, or null when it has ended or holds no label or slot. */
  previewOrigin(previewId: string): string | null {
    const p = this.previews.get(previewId)
    if (!p) return null
    return this.hostOrigin(p)
  }

  private hostOrigin(p: { label: string | null; slot: number | null }): string | null {
    if (this.d.mode === 'subdomain' && this.d.domain) return `https://${p.label}.${this.d.domain}`
    if (this.d.mode === 'port' && p.slot !== null) return `${new URL(this.d.origin).protocol}//${this.originHost}:${p.slot}`
    return null
  }

  enterCode(previewId: string, chatOk: boolean, sessionKey: string): string {
    if (!chatOk || !this.previews.has(previewId)) throw new Error('Preview not available')
    this.prune()
    const code = this.d.random(32).toString('base64url')
    this.codes.set(sha(code), { previewId, sessionKey, expiresAt: this.d.now() + PREVIEW_LIMITS.codeMs })
    return code
  }

  redeemCode(previewId: string, code: string): string | null {
    const h = sha(code)
    const c = this.codes.get(h)
    if (!c) return null
    this.codes.delete(h) // single use, even when it fails below
    if (c.previewId !== previewId || c.expiresAt < this.d.now() || !this.previews.has(previewId)) return null
    return this.newCookie({ previewId, linkId: null, sessionKey: c.sessionKey, expiresAt: this.d.now() + PREVIEW_LIMITS.cookieMs })
  }

  private newCookie(e: CookieEntry): string {
    const v = this.d.random(32).toString('base64url')
    this.cookies.set(sha(v), e)
    return v
  }

  async checkCookie(h: ParsedHost, value: string): Promise<boolean> {
    const key = sha(value)
    const e = this.cookies.get(key)
    if (!e) return false
    if (e.expiresAt <= this.d.now()) {
      this.cookies.delete(key)
      return false
    }
    const hit = this.byHost(h)
    if (!hit || hit.preview.id !== e.previewId || (hit.link?.id ?? null) !== e.linkId) return false
    if (e.sessionKey !== null) {
      try {
        if (!(await this.d.sessionValid(e.sessionKey))) return false
      } catch {
        return false
      }
    }
    return true
  }

  /** Bind the pair to the cookie again after asynchronous auth, closing invalidation races. */
  trackUpgrade(h: ParsedHost, value: string, client: { destroy(): unknown }, upstream: { destroy(): unknown }): (() => void) | null {
    const entry = this.cookies.get(sha(value))
    const hit = this.byHost(h)
    if (
      this.down ||
      !entry ||
      entry.expiresAt <= this.d.now() ||
      !hit ||
      hit.preview.id !== entry.previewId ||
      (hit.link?.id ?? null) !== entry.linkId
    )
      return null
    let active = true
    let timer: Timer | null = null
    const unregister = (): void => {
      if (!active) return
      active = false
      this.upgrades.delete(connection)
      if (timer !== null) this.d.clearTimer(timer)
    }
    const connection = {
      entry,
      close: (): void => {
        if (!active) return
        unregister()
        client.destroy()
        upstream.destroy()
      }
    }
    this.upgrades.add(connection)
    timer = this.d.setTimer(connection.close, entry.expiresAt - this.d.now())
    ;(timer as { unref?: () => void } | null)?.unref?.()
    return unregister
  }

  private closeUpgrades(match: (entry: CookieEntry) => boolean): void {
    for (const c of this.upgrades) if (match(c.entry)) c.close()
  }

  sessionEnded(key: string | 'all'): void {
    this.closeUpgrades((e) => e.sessionKey !== null && (key === 'all' || e.sessionKey === key))
    for (const [h, e] of this.cookies) if (e.sessionKey !== null && (key === 'all' || e.sessionKey === key)) this.cookies.delete(h)
  }

  // --- public links ---

  async makePublic(previewId: string, ttl: PublicTtl, password: string | null): Promise<{ url: string }> {
    const mode = this.d.mode
    const tunnelMode = mode === 'direct' || mode === 'off'
    if (tunnelMode && !this.d.openTunnel) throw new Error('cloudflared not found')
    const check = (): { p: Preview; until: number } => {
      const p = this.previews.get(previewId)
      if (!p || this.down) throw new Error('Preview not available')
      if (!p.main) throw new Error('Only the main preview can be public')
      const until = this.d.untilOf(p.processId)
      if (until === null) throw new Error('Preview not available')
      this.prune()
      if (p.publicLinks.filter((l) => this.linkLive(l)).length >= PREVIEW_LIMITS.publicPerPreview)
        throw new Error('Too many public links on this preview')
      return { p, until }
    }
    check() // before the costly hash
    const passwordHash = password ? await hashPassword(password) : null
    const { p, until } = check() // state may have changed while hashing
    const link: PublicLink = {
      id: 'pl_' + this.d.random(6).toString('hex'),
      label: null,
      slot: null,
      tokenHash: '',
      createdAt: this.d.now(),
      expiresAt: publicExpiry(this.d.now(), ttl, until),
      passwordHash,
      revokedAt: null,
      needsClearSiteData: false
    }
    if (link.expiresAt <= link.createdAt) throw new Error('Preview not available')
    if (mode === 'port') {
      this.giveSlot(link)
      if (link.slot === null) throw new Error(previewSlotsFullText(this.heldSlots().size))
    } else {
      link.label = this.newLabel()
    }
    const token = this.d.random(32).toString('base64url')
    link.tokenHash = sha(token)
    p.publicLinks.push(link)
    let tunnelUrl: string | null = null
    if (tunnelMode) {
      if (this.tunnels.size >= 5) {
        p.publicLinks = p.publicLinks.filter((l) => l !== link)
        throw new Error('Too many public tunnels')
      }
      const controller = new AbortController()
      let listener: Awaited<ReturnType<typeof openTunnelListener>> | undefined
      let tunnel: Tunnel | undefined
      let timer: Timer | null = null
      const resource = {
        close: (): void => {
          controller.abort()
          listener?.close()
          tunnel?.close()
          if (timer !== null) this.d.clearTimer(timer)
        }
      }
      this.tunnels.set(link.id, resource)
      timer = this.d.setTimer(() => this.closeTunnel(link.id), link.expiresAt - this.d.now())
      ;(timer as { unref?: () => void })?.unref?.()
      try {
        listener = await (this.d.listen ?? openTunnelListener)(this, link.id)
        if (controller.signal.aborted) throw new Error('Preview not available')
        tunnel = await this.d.openTunnel!(listener.port, controller.signal, () => this.revoke(p.id, link.id))
        if (controller.signal.aborted || this.down || !this.previews.has(p.id) || !this.linkLive(link))
          throw new Error('Preview not available')
        listener.pin(tunnel.url)
        tunnelUrl = tunnel.url
      } catch (error) {
        resource.close()
        this.tunnels.delete(link.id)
        p.publicLinks = p.publicLinks.filter((l) => l !== link)
        throw new Error(
          error instanceof Error && error.message === 'cloudflared not found' ? 'cloudflared not found' : "Couldn't open a tunnel"
        )
      }
    }
    this.d.audit({ kind: 'preview-public', chatId: p.chatId, previewId: p.id })
    this.d.push(p.chatId)
    return { url: `${tunnelUrl ?? this.hostOrigin(link)}/__zumi/open/${token}` }
  }

  async openPublic(h: ParsedHost, token: string, password: string | null): Promise<'ok' | 'password' | 'bad'> {
    const link = this.byHost(h)?.link
    if (!link) return 'bad'
    const a = Buffer.from(sha(token), 'hex')
    const b = Buffer.from(link.tokenHash, 'hex')
    if (a.length !== b.length || !timingSafeEqual(a, b)) return 'bad'
    if (link.passwordHash === null) return 'ok'
    if (password === null || password === '') return 'password'
    return (await verifyPassword(password, link.passwordHash)) ? 'ok' : 'bad'
  }

  cookieForLink(linkId: string): string {
    for (const p of this.previews.values()) {
      const l = p.publicLinks.find((x) => x.id === linkId)
      if (!l || !this.linkLive(l)) continue
      return this.newCookie({
        previewId: p.id,
        linkId: l.id,
        sessionKey: null,
        expiresAt: Math.min(this.d.now() + PREVIEW_LIMITS.cookieMs, l.expiresAt)
      })
    }
    throw new Error('Link not available')
  }

  revoke(previewId: string, linkId: string): void {
    const p = this.previews.get(previewId)
    const l = p?.publicLinks.find((x) => x.id === linkId)
    if (!p || !l || l.revokedAt !== null) return
    l.revokedAt = this.d.now()
    this.closeTunnel(linkId)
    this.closeUpgrades((e) => e.linkId === linkId)
    for (const [h, e] of this.cookies) if (e.linkId === linkId) this.cookies.delete(h)
    this.reallocSlots()
    this.d.audit({ kind: 'preview-revoke', chatId: p.chatId, previewId: p.id })
    this.d.push(p.chatId)
  }

  /** Task 5's per-IP limiter calls this when it trips. */
  noteLockout(previewId: string): void {
    const p = this.previews.get(previewId)
    if (p) this.d.audit({ kind: 'preview-lockout', chatId: p.chatId, previewId })
  }

  // --- housekeeping ---

  /** Lazy cleanup so expired codes, cookies and links cannot pile up. */
  private prune(): void {
    const now = this.d.now()
    for (const [h, c] of this.codes) if (c.expiresAt < now) this.codes.delete(h)
    const dead = new Set<string>()
    for (const p of this.previews.values()) {
      const before = p.publicLinks.length
      for (const l of p.publicLinks) if (!this.linkLive(l)) dead.add(l.id)
      // Expired links vanish at once; revoked ones stay visible, capped.
      let revoked = p.publicLinks.filter((l) => l.revokedAt !== null)
      revoked = revoked.slice(0, Math.max(0, revoked.length - MAX_DEAD_LINKS))
      p.publicLinks = p.publicLinks.filter((l) => (l.revokedAt === null ? l.expiresAt > now : !revoked.includes(l)))
      if (p.publicLinks.length !== before) this.d.push(p.chatId)
    }
    for (const [h, e] of this.cookies) {
      if (e.expiresAt <= now || (e.linkId !== null && dead.has(e.linkId))) this.cookies.delete(h)
    }
    this.reallocSlots()
  }

  private closeTunnel(id: string): void {
    const t = this.tunnels.get(id)
    this.tunnels.delete(id)
    t?.close()
  }

  shutdown(): void {
    for (const id of this.tunnels.keys()) this.closeTunnel(id)
    this.down = true
    this.checkSettlers()
    this.closeUpgrades(() => true)
    for (const tr of this.tracked.values()) if (tr.timer !== null) this.d.clearTimer(tr.timer)
    this.tracked.clear()
    this.previews.clear()
    this.cookies.clear()
    this.codes.clear()
  }
}

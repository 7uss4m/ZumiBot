import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { MiniAppDataFeed, MiniAppFormat, PinnedMiniApp } from '@zumibot/shared/miniApps'
import {
  MINIAPP_REVIEW_TTL_MS,
  mergeIssues,
  sortIssues,
  type MiniAppShareLink,
  type MiniAppShareReview,
  type MiniAppShareTheme,
  type ShareIssue
} from '@zumibot/shared/miniAppShare'
import { bridgeCalls, dataFingerprints, scanCode, scanData } from '@zumibot/shared/miniAppScan'
import type { ShareTtl } from '@zumibot/shared/share'
import { redactInput } from '../audit/auditRedact'
import type { AuditService } from '../audit/auditService'
import { MINIAPP_AUDIT_TOOL } from './miniAppBridge'
import type { ShareDocResult } from './miniAppShareDoc'
import { MINIAPP_REVIEW_TIMEOUT_MS, type ShareReviewInput, type ShareReviewResult } from './miniAppShareReview'
import type { MiniAppShareStore } from './miniAppShareStore'
import type { MiniAppChange, MiniAppStore } from './miniAppStore'

const AGAIN = 'Review this app again before sharing'
const PAUSED_TITLE = 'Shared app paused'

/** sha256 of `format\ncode`: a review is good only for the code it read. */
export function codeHash(format: MiniAppFormat, code: string): string {
  return createHash('sha256').update(`${format}\n${code}`).digest('hex')
}

export interface MiniAppShareDeps {
  store: MiniAppShareStore
  apps: Pick<MiniAppStore, 'get' | 'getData'>
  /** A folder that exists (the data dir): the review reads no files, and the source chat may be gone. */
  cwd: string
  /** `meta` names what the call's cost is recorded under (the app's chat, or null). */
  review(
    input: ShareReviewInput,
    signal: AbortSignal,
    meta: { appId: string; chatId: string | null }
  ): Promise<ShareReviewResult | { error: string }>
  buildDoc(app: { format: MiniAppFormat; code: string }, theme: MiniAppShareTheme, nonce: string): Promise<ShareDocResult>
  audit: Pick<AuditService, 'record'>
  notify(title: string, body: string): void
  changed(appId: string): void
  now?(): number
  permissionMode?: string
}

interface Stored {
  review: MiniAppShareReview
  fps: string[] // every data finding the review saw
  highFps: string[]
}

export class MiniAppShareService {
  private reviews = new Map<string, Stored>()
  // The high fingerprints of a feed as last served, per app: one scan per feed version, never kept across a new `updatedAt`.
  private served = new Map<string, { updatedAt: number; high: string[] }>()
  private readonly now: () => number

  constructor(private readonly d: MiniAppShareDeps) {
    this.now = d.now ?? Date.now
  }

  list(appId: string): MiniAppShareLink[] {
    return this.d.store.list(appId)
  }

  async reviewShare(appId: string): Promise<MiniAppShareReview> {
    const app = await this.d.apps.get(appId)
    if (!app) throw new Error('Mini-app not found')
    this.dropExpired()
    const data = (await this.d.apps.getData(appId))?.value ?? null
    const scan: ShareIssue[] = sortIssues([...scanCode(app.code), ...scanData(data)])
    const dataIssues = scan.filter((i) => i.where === 'data')
    let result: ShareReviewResult | { error: string }
    try {
      result = await this.d.review(
        {
          title: app.title,
          code: app.code,
          data,
          refreshHow: app.refreshHow ?? null,
          live: app.refresh != null,
          scan,
          calls: bridgeCalls(app.code)
        },
        AbortSignal.timeout(MINIAPP_REVIEW_TIMEOUT_MS + 5_000),
        { appId, chatId: app.chatId }
      )
    } catch {
      result = { error: 'The review did not finish.' }
    }
    // Scan issues are kept whole in `scan`; an AI issue that repeats a scan title is dropped.
    const ai = 'error' in result ? result : { ...result, issues: mergeIssues(scan, result.issues).filter((i) => i.source === 'ai') }
    const review: MiniAppShareReview = {
      reviewId: randomUUID(),
      appId,
      codeHash: codeHash(app.format, app.code),
      createdAt: this.now(),
      live: app.refresh != null,
      scan,
      ai
    }
    this.reviews.set(review.reviewId, {
      review,
      fps: dataFingerprints(dataIssues),
      highFps: dataFingerprints(dataIssues.filter((i) => i.severity === 'high'))
    })
    return review
  }

  async share(appId: string, o: { reviewId: string; ttl: ShareTtl; theme: MiniAppShareTheme }): Promise<MiniAppShareLink> {
    const { app, stored } = await this.usable(appId, o.reviewId)
    const doc = await this.d.buildDoc(app, o.theme, randomBytes(16).toString('base64url'))
    if (!doc.ok) throw new Error(doc.error)
    const link = await this.d.store.create({
      appId,
      title: app.title,
      ttl: o.ttl,
      html: doc.html,
      reviewedHash: stored.review.codeHash,
      dataFindings: stored.fps
    })
    // A change during the build had no link to pause: look again now that there is one.
    await this.reconcile(appId, link.id)
    await this.audit('share', app, link.id)
    this.d.changed(appId)
    return this.d.store.list(appId).find((l) => l.id === link.id) ?? link
  }

  async resumeShare(linkId: string, o: { reviewId: string; theme: MiniAppShareTheme }): Promise<MiniAppShareLink> {
    const link = this.d.store.list().find((l) => l.id === linkId)
    if (!link) throw new Error('This link has expired or was revoked.')
    const { app, stored } = await this.usable(link.appId, o.reviewId)
    const doc = await this.d.buildDoc(app, o.theme, randomBytes(16).toString('base64url'))
    if (!doc.ok) throw new Error(doc.error)
    const back = await this.d.store.resume(linkId, { html: doc.html, reviewedHash: stored.review.codeHash, dataFindings: stored.fps })
    if (!back) throw new Error('This link has expired or was revoked.')
    await this.reconcile(app.id, linkId)
    await this.audit('resume', app, linkId)
    this.d.changed(app.id)
    return this.d.store.list(app.id).find((l) => l.id === linkId) ?? back
  }

  async revoke(linkId: string): Promise<void> {
    const link = this.d.store.list().find((l) => l.id === linkId)
    if (!link) return
    await this.d.store.revoke(linkId)
    await this.audit('revoke', { id: link.appId, title: link.title }, linkId)
    this.d.changed(link.appId)
  }

  /** Before the app record goes: its links and documents are gone first. */
  async revokeApp(appId: string): Promise<void> {
    const links = this.d.store.list(appId)
    if (links.length === 0) return
    await this.d.store.revokeApp(appId)
    this.served.delete(appId)
    for (const l of links) await this.audit('revoke', { id: appId, title: l.title }, l.id)
    this.d.changed(appId)
  }

  /** The owner accepts the data as it is now: its findings count as reviewed and a data pause ends. */
  async resumeData(appId: string): Promise<void> {
    const data = (await this.d.apps.getData(appId))?.value ?? null
    await this.d.store.resumeData(appId, dataFingerprints(scanData(data)))
    const app = await this.d.apps.get(appId)
    for (const l of this.d.store.list(appId)) await this.audit('resumeData', app ?? { id: appId, title: l.title }, l.id)
    this.d.changed(appId)
  }

  /** For the HTTP route: undefined = no live link (or paused for code); {paused} = paused for data; else the feed or null. */
  async shareData(token: string): Promise<MiniAppDataFeed | null | { paused: true } | undefined> {
    const link = this.d.store.find(token)
    if (!link || link.paused === 'code') return undefined
    if (link.paused === 'data') return { paused: true }
    const feed = await this.d.apps.getData(link.appId)
    // Fail closed: the feed is scanned as it is served, so a missed or failed pause never lets an unreviewed secret out.
    if (feed && this.highOf(link.appId, feed).some((f) => !link.dataFindings.includes(f))) {
      try {
        const app = await this.d.apps.get(link.appId)
        if (app) await this.pauseForData(app, feed.value)
      } catch (err) {
        console.error('miniapp share pause failed:', err instanceof Error ? err.message : 'error')
      }
      return { paused: true }
    }
    return feed
  }

  /** The store's listener: code or data changed on any path. */
  async onAppChange(c: MiniAppChange): Promise<void> {
    const links = this.d.store.list(c.appId)
    if (links.length === 0) return
    const app = await this.d.apps.get(c.appId)
    if (!app) return
    if (c.kind === 'code') {
      await this.d.store.setPaused(c.appId, 'code')
      await this.audit('pauseCode', app, links[0]!.id)
      this.d.changed(c.appId)
      return
    }
    await this.pauseForData(app, c.value)
  }

  /** Pauses (for data) every link that has not accepted a high finding in `value`; tells the owner once per pause. */
  private async pauseForData(app: PinnedMiniApp, value: unknown): Promise<void> {
    const high = dataFingerprints(scanData(value).filter((i) => i.severity === 'high'))
    const paused = await this.d.store.pauseData(app.id, high)
    if (paused === 0) return
    this.d.notify(PAUSED_TITLE, `A data update in "${app.title}" looked like it contains a secret. Shared links stopped sending data.`)
    const l = this.d.store.list(app.id).find((x) => x.paused === 'data')
    await this.audit('pauseData', app, l?.id ?? '')
    this.d.changed(app.id)
  }

  private highOf(appId: string, feed: MiniAppDataFeed): string[] {
    const hit = this.served.get(appId)
    if (hit && hit.updatedAt === feed.updatedAt) return hit.high
    const high = dataFingerprints(scanData(feed.value).filter((i) => i.severity === 'high'))
    this.served.set(appId, { updatedAt: feed.updatedAt, high })
    return high
  }

  /** After a link is made or resumed: code or data that changed while it was built pauses that link (only) now. */
  private async reconcile(appId: string, linkId: string): Promise<void> {
    try {
      const app = await this.d.apps.get(appId)
      if (!app) throw new Error('Mini-app not found')
      const link = this.d.store.list(appId).find((l) => l.id === linkId)
      if (link && link.reviewedHash !== codeHash(app.format, app.code)) {
        await this.d.store.pauseLink(linkId, 'code')
        await this.audit('pauseCode', app, linkId)
      }
      const feed = await this.d.apps.getData(appId)
      if (feed) await this.pauseForData(app, feed.value)
    } catch (err) {
      // Could not check: the link must not stay live unchecked.
      console.error('miniapp share check failed:', err instanceof Error ? err.message : 'error')
      await this.d.store.pauseLink(linkId, 'code').catch(() => false)
    }
  }

  private async usable(appId: string, reviewId: string): Promise<{ app: PinnedMiniApp; stored: Stored }> {
    this.dropExpired()
    const app = await this.d.apps.get(appId)
    if (!app) throw new Error('Mini-app not found')
    const stored = this.reviews.get(reviewId)
    if (!stored || stored.review.appId !== appId || stored.review.codeHash !== codeHash(app.format, app.code)) throw new Error(AGAIN)
    // Data that gained a secret since the review would go out unreviewed.
    const data = (await this.d.apps.getData(appId))?.value ?? null
    const high = dataFingerprints(scanData(data).filter((i) => i.severity === 'high'))
    if (high.some((f) => !stored.fps.includes(f))) throw new Error(AGAIN)
    return { app, stored }
  }

  private dropExpired(): void {
    const now = this.now()
    for (const [id, s] of this.reviews) if (now - s.review.createdAt > MINIAPP_REVIEW_TTL_MS) this.reviews.delete(id)
  }

  /** Link ids only, never a token. */
  private async audit(action: string, app: { id: string; title: string }, linkId: string): Promise<void> {
    const full = await this.d.apps.get(app.id).catch(() => null)
    const { input, inputCut } = redactInput(
      MINIAPP_AUDIT_TOOL,
      { action: `share:${action}`, appId: app.id, appTitle: app.title, linkId },
      new Map()
    )
    try {
      await this.d.audit.record({
        ts: this.now(),
        durationMs: null,
        chatId: full?.chatId ?? '',
        itemId: null,
        turnId: null,
        agent: full?.createdBy?.agent ?? 'miniapp',
        subagent: null,
        parentToolUseId: null,
        engine: 'claude',
        runKind: 'chat',
        mode: this.d.permissionMode ?? 'auto',
        isolation: 'off',
        tool: MINIAPP_AUDIT_TOOL,
        input,
        inputCut,
        decision: { kind: 'runByUser' },
        outcome: 'ok',
        error: null
      })
    } catch (err) {
      console.error('miniapp share audit failed:', err instanceof Error ? err.message : 'error')
    }
  }
}

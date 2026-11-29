import {
  PACK_TEXT,
  assemblePack,
  packFileName,
  type ExportPlan,
  type ExportPreview,
  type ExportRequest,
  type InstallResult
} from '@zumibot/shared/agentPack'
import { parsePackChoices } from '@zumibot/shared/agentPackChoices'
import { reviewOf, type PackChoices, type PackReview } from '@zumibot/shared/agentPackReview'
import { buildPack, exportPlan, type PackSources } from './exportPack'
import { installPack, reviewFor, type InstallDeps } from './installPack'
import { StagedPacks } from './stagedPacks'
import { PackError, readZip, writeZip } from './zipFormat'

const EMPTY_LOCAL = { agentNames: [], reserved: [], skillNames: [], apiKeys: [], logins: [], chats: [] }

const FINISHED_KEPT = 10

/** What import needs on top of what export reads; absent in a service that only exports. */
export type PackImport = InstallDeps & { staged?: StagedPacks }

/** Agent packs on the server: what the export dialog needs and the zip, and import (stage a pack in memory, then install the user's choices). */
export class PackService {
  private readonly staged: StagedPacks
  // Installs run one after another, whichever pack they come from: two of them at once could both pass the name checks and the
  // later write would replace the earlier one's agent file (the store writes atomically over a file that appeared meanwhile).
  private queue: Promise<unknown> = Promise.resolve()
  // A token installing now shares one promise, so a double click gets the same answer; a finished install's result is held briefly
  // (the pack itself is gone), so a repeat after it gets that answer instead of `expired`.
  private readonly inflight = new Map<string, Promise<InstallResult>>()
  private readonly finished = new Map<string, InstallResult>()

  constructor(
    private readonly src: PackSources,
    private readonly imp?: PackImport
  ) {
    this.staged = imp?.staged ?? new StagedPacks()
  }

  private importer(): PackImport {
    if (!this.imp) throw new Error('Importing agent packs is not available')
    return this.imp
  }

  /**
   * Reads an uploaded `.zumipack` in memory, keeps the parsed pack under a token, and returns its review. Nothing is written or
   * started. A pack the zip guards or the manifest refuse is a `PackError` with its fixed sentence.
   */
  async stage(buf: Buffer): Promise<PackReview> {
    const d = this.importer()
    const pack = assemblePack(readZip(buf))
    if ('error' in pack) throw new PackError(pack.error)
    // Reviewed before it is kept, so a token only ever names a pack whose review was built.
    const review = await reviewFor(d, pack, '')
    review.token = this.staged.add(pack)
    return review
  }

  /**
   * A client's choices rebuilt against the staged pack's own ids (`parsePackChoices`), so the RPC can refuse a malformed shape before
   * anything reads it. `'expired'` when the token is unknown or past its 30 minutes, null when the shape does not fit.
   */
  choicesFor(token: string, raw: unknown): PackChoices | 'expired' | null {
    const pack = this.staged.get(token)
    if (!pack) return 'expired'
    // Hook, server, rule and picker ids do not depend on this machine: an empty one gives the pack's own ids.
    const ids = reviewOf(pack, { agentNames: [], reserved: [], skillNames: [], apiKeys: [], logins: [], chats: [] }, '')
    return parsePackChoices(raw, ids)
  }

  /**
   * Installs the user's choices from a staged pack, strictly after every install before it: a later one validates against the state the
   * earlier one left (a name it took is refused). The pack is dropped once installed; a refusal leaves it staged for another try.
   * A repeat for a token that is installing, or that just installed, returns that install's result.
   */
  install(token: string, choices: PackChoices): Promise<InstallResult> {
    const d = this.importer()
    const running = this.inflight.get(token)
    if (running) return running
    const done = this.finished.get(token)
    if (done) return Promise.resolve(done)
    const run = this.queue.then(async (): Promise<InstallResult> => {
      const pack = this.staged.get(token)
      if (!pack) return { ok: false, error: PACK_TEXT.expired }
      const result = await installPack(d, pack, choices)
      if (result.ok) {
        this.staged.discard(token)
        this.finished.set(token, result)
        // A few are enough: the repeat that matters comes within moments of the first.
        while (this.finished.size > FINISHED_KEPT) this.finished.delete(this.finished.keys().next().value as string)
      }
      return result
    })
    // The queue goes on whatever this install did (installPack does not throw, but a failed step must never wedge the line).
    this.queue = run.catch(() => undefined)
    this.inflight.set(token, run)
    const clear = (): void => void this.inflight.delete(token)
    run.then(clear, clear)
    return run
  }

  discard(token: string): void {
    this.staged.discard(token)
  }

  exportPlan(agent: string): Promise<ExportPlan> {
    return exportPlan(this.src, agent)
  }

  /** The review the importer will see for this request, built from the real pack. A refusal is `error`, a fixed sentence. */
  async exportPreview(req: ExportRequest): Promise<ExportPreview> {
    // A Vault that cannot be opened holds no secrets to match, so the secret check had nothing to look for: say so, do not refuse.
    const status = this.src.vault.status()
    const vaultUnchecked = status === 'keyMissing' || status === 'keyMismatch'
    try {
      const { pack, homeHits, keys } = await buildPack(this.src, req)
      // No local state: nothing clashes on the exporter's own machine, so the review is the pack alone.
      const { token: _token, local: _local, defaults: _defaults, ...review } = reviewOf(pack, EMPTY_LOCAL, '')
      return { review, homeHits, keys, vaultUnchecked, error: null }
    } catch (err) {
      if (!(err instanceof PackError)) throw err
      return {
        review: {
          name: req.name,
          description: req.description,
          createdWith: this.src.version,
          main: req.agent,
          agents: [],
          skills: [],
          workflows: [],
          routines: [],
          folders: [],
          keys: [],
          httpKeys: [],
          chats: [],
          emailAccounts: []
        },
        homeHits: [],
        keys: [],
        vaultUnchecked,
        error: err.message
      }
    }
  }

  /** The `.zumipack` bytes. The zip is read back with the importer's own guards, so a pack it would refuse is never handed out. */
  async exportZip(req: ExportRequest): Promise<{ fileName: string; data: Buffer }> {
    const { files } = await buildPack(this.src, req)
    const data = writeZip(files)
    readZip(data)
    return { fileName: packFileName(req.name), data }
  }
}

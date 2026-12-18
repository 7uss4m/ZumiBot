import { promises as fs } from 'node:fs'
import { basename, isAbsolute, dirname, join } from 'node:path'
import { displayName } from '@zumibot/shared/agentName'
import {
  COACH_DISMISS_UNDO_MS,
  COACH_UNDO_MS,
  coachEdit,
  coachMemoryInput,
  normalizeRule,
  ruleProblem,
  type CoachApplyItem,
  type CoachBatchResult,
  type CoachEntry,
  type CoachFile,
  type CoachPreview,
  type CoachProposal,
  type CoachTarget
} from '@zumibot/shared/coach'
import { effectiveLimit, memoryFull } from '@zumibot/shared/memory'
import type { AgentSummary } from '@zumibot/shared/types'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import type { ChatStore } from '../store/chatStore'
import type { MemoryStore } from '../memory/memoryStore'
import { hashText, projectClaudeMd, readText, targetLabel, userClaudeMd, validTargets, writeAgentBody, writeClaudeMd } from './coachTargets'
import type { CoachStore } from './coachStore'

const CHANGED = 'The file changed. Review the new diff.'
const CHANGED_SINCE = 'The file changed since. Undo it by hand.'
const TOO_LATE = 'Too late to undo.'
const GONE = 'That suggestion is gone.'
// A write or read that failed: an fs message names the path, which never goes to a client.
const FAILED = 'Could not save the change.'
// The file was written but coach.json was not: the card refetches and Undo/Apply find the file as it now is.
const NOT_RECORDED = 'The change was made but not recorded.'

export interface CoachActionsDeps {
  store: CoachStore
  chats: Pick<ChatStore, 'get'>
  agents(): Promise<AgentSummary[]>
  memory: Pick<MemoryStore, 'save' | 'remove' | 'dirOf' | 'count'>
  agentsDir: string
  home: string
  claudeDir: string
  changed(): void
  now(): number
}

type Applied = NonNullable<CoachProposal['applied']>

interface Context {
  agent: AgentSummary
  project: string | null
  targets: CoachTarget[]
}

// Zumi Bot's file is written by the server and a remote agent's body is not its instructions.
const usable = (a: AgentSummary): boolean => a.error === null && a.name !== ZUMI_BOT_NAME && a.provider !== 'ag-ui'

const dupKey = (p: CoachProposal): string => `${p.scope}\n${normalizeRule(p.rule)}`

/** The Inbox's coach proposals: what each would change, applying one, dismissing, and undoing either. */
export class CoachActions {
  // Apply, dismiss and undo of one server never interleave: two applies to one file would both pass the hash check.
  private tail: Promise<unknown> = Promise.resolve()

  constructor(private readonly d: CoachActionsDeps) {}

  list(): Promise<CoachEntry[]> {
    return this.serial(() => this.doList())
  }

  private async doList(): Promise<CoachEntry[]> {
    const at = this.d.now()
    const cur = await this.d.store.read()
    const merged = collapse(cur, at)
    if (merged) {
      // A failed write only means the duplicates are hidden again next time: this answer already leaves them out.
      await this.d.store.mutate((f) => collapse(f, at)).catch(() => undefined)
    }
    const file = merged ?? cur
    const agents = await this.d.agents()
    const out: CoachEntry[] = []
    for (const p of [...file.proposals].sort((a, b) => a.createdAt - b.createdAt)) {
      if (p.status === 'pending') {
        const ctx = await this.context(p, agents)
        if (!ctx) continue
        const previews = await this.previews(ctx)
        if (previews.length > 0) out.push({ proposal: p, previews })
      } else if (!agents.some((a) => a.name === p.agent)) {
        // A deleted agent's decided entries leave too (they stay in the file for dedupe): their Undo could only fail.
        continue
      } else if (p.status === 'applied') {
        if (p.applied && at - p.applied.at <= COACH_UNDO_MS) out.push({ proposal: p, previews: [] })
      } else if (at - (p.decidedAt ?? 0) <= COACH_DISMISS_UNDO_MS) {
        out.push({ proposal: p, previews: [] })
      }
    }
    return out
  }

  apply(id: string, target: CoachTarget, rule: string, hash: string): Promise<void> {
    return this.serial(() => this.doApply(id, target, rule, hash))
  }

  /** Applies several pending proposals in order, tracking updated hashes so two items targeting the same file both succeed. */
  applyMany(items: readonly CoachApplyItem[]): Promise<CoachBatchResult> {
    return this.serial(async () => {
      const applied: string[] = []
      const failed: Array<{ id: string; error: string }> = []
      const initialHashes = new Map<string, string>()
      const currentHashes = new Map<string, string>()
      for (const item of items) {
        try {
          await this.doApply(item.id, item.target, item.rule, item.hash, { initialHashes, currentHashes })
          applied.push(item.id)
        } catch (err) {
          failed.push({ id: item.id, error: err instanceof Error ? err.message : FAILED })
        }
      }
      return { applied, failed }
    })
  }

  dismiss(id: string): Promise<void> {
    return this.serial(async () => {
      const at = this.d.now()
      let found = false
      try {
        await this.d.store.mutate((f) => {
          const p = f.proposals.find((x) => x.id === id)
          if (!p || p.status !== 'pending') return null
          found = true
          return { ...f, proposals: f.proposals.map((x) => (x === p ? { ...x, status: 'dismissed', decidedAt: at, updatedAt: at } : x)) }
        })
      } catch {
        throw new Error(FAILED) // an fs message names the data folder
      }
      if (!found) throw new Error(GONE)
    })
  }

  /** Dismisses all pending proposals matching `ids` in one atomic write; each keeps its Undo window. */
  dismissMany(ids: readonly string[]): Promise<{ dismissed: number }> {
    return this.serial(async () => {
      const want = new Set(ids)
      if (want.size === 0) return { dismissed: 0 }
      const at = this.d.now()
      let dismissed = 0
      try {
        await this.d.store.mutate((f) => {
          let changed = false
          const proposals = f.proposals.map((x) => {
            if (!want.has(x.id) || x.status !== 'pending') return x
            changed = true
            dismissed++
            return { ...x, status: 'dismissed' as const, decidedAt: at, updatedAt: at }
          })
          return changed ? { ...f, proposals } : null
        })
      } catch {
        throw new Error(FAILED)
      }
      return { dismissed }
    })
  }

  undo(id: string): Promise<void> {
    return this.serial(() => this.doUndo(id))
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn)
    this.tail = run.catch(() => undefined)
    return run
  }

  /** The proposal's agent and where its project rule would go. Null: the agent is gone or cannot be coached. */
  private async context(p: CoachProposal, agents: AgentSummary[]): Promise<Context | null> {
    const agent = agents.find((a) => a.name === p.agent && usable(a))
    if (!agent) return null
    // coach.json syncs between machines, so a stored path is only a hint: a chat that exists says where its project rule goes.
    const meta = await this.d.chats.get(p.chatId)
    const project = meta ? await projectClaudeMd(meta, this.d.home).catch(() => null) : await storedProject(p.projectPath)
    return { agent, project, targets: validTargets(agent, project) }
  }

  private async previews(ctx: Context): Promise<CoachPreview[]> {
    const out: CoachPreview[] = []
    for (const target of ctx.targets) {
      try {
        const path = this.pathOf(target, ctx)
        const before = target === 'memory' ? null : await readText(path)
        // An agent file that vanished has nothing to edit; a full memory folder takes nothing more.
        if (target === 'agent' && before === null) continue
        if (target === 'memory' && (await this.d.memory.count(ctx.agent.name)) >= effectiveLimit(ctx.agent.memoryLimit)) continue
        out.push({ target, label: targetLabel(target, displayName(ctx.agent.name)), path, before, hash: hashText(before) })
      } catch {
        // An unreadable file: that target is not offered.
      }
    }
    return out
  }

  private pathOf(target: CoachTarget, ctx: Context): string {
    switch (target) {
      case 'agent':
        return ctx.agent.filePath
      case 'memory':
        return this.d.memory.dirOf(ctx.agent.name)
      case 'project':
        return ctx.project!
      case 'everyone':
        return userClaudeMd(this.d.claudeDir)
    }
  }

  private async doApply(
    id: string,
    target: CoachTarget,
    rule: string,
    hash: string,
    batch?: { initialHashes: Map<string, string>; currentHashes: Map<string, string> }
  ): Promise<void> {
    const p = (await this.d.store.read()).proposals.find((x) => x.id === id)
    if (!p || p.status !== 'pending') throw new Error(GONE)
    const problem = ruleProblem(rule)
    if (problem !== null) throw new Error(problem)
    const text = rule.trim()
    const ctx = await this.context(p, await this.d.agents())
    if (!ctx || !ctx.targets.includes(target)) throw new Error(GONE)
    const at = this.d.now()
    const limit = effectiveLimit(ctx.agent.memoryLimit)
    let applied: Applied
    try {
      applied =
        target === 'memory'
          ? await this.applyMemory(p, ctx, text, hash, limit, at)
          : await this.applyFile(p, target, ctx, text, hash, at, batch)
    } catch (err) {
      throw clean(err, [CHANGED, memoryFull(limit)])
    }
    try {
      await this.d.store.mutate((f) => ({
        ...f,
        proposals: f.proposals.map((x) =>
          x.id === id ? { ...x, status: 'applied', rule: text, decidedAt: at, updatedAt: at, applied } : x
        )
      }))
    } catch {
      throw new Error(NOT_RECORDED)
    }
  }

  private async applyMemory(p: CoachProposal, ctx: Context, rule: string, hash: string, limit: number, at: number): Promise<Applied> {
    if (hash !== hashText(null)) throw new Error(CHANGED)
    const file = await this.d.memory.save(ctx.agent.name, null, coachMemoryInput(rule, p.quote), null, limit)
    // What Undo compares against, so a memory the user has edited since is never trashed.
    const after = await readText(join(this.d.memory.dirOf(ctx.agent.name), file))
    return { target: 'memory', path: file, ...(after === null ? {} : { before: null, after }), at }
  }

  private async applyFile(
    p: CoachProposal,
    target: CoachTarget,
    ctx: Context,
    rule: string,
    hash: string,
    at: number,
    batch?: { initialHashes: Map<string, string>; currentHashes: Map<string, string> }
  ): Promise<Applied> {
    const path = this.pathOf(target, ctx)
    const before = await readText(path)
    const initial = batch?.initialHashes.get(path)
    const expectedDisk = initial !== undefined ? batch!.currentHashes.get(path)! : hash
    if (initial !== undefined && hash !== initial) throw new Error(CHANGED)
    if (hashText(before) !== expectedDisk) throw new Error(CHANGED)
    if (target === 'agent' && before === null) throw new Error(GONE)
    const after = coachEdit(before, rule, p.replace ?? null, target === 'agent' ? 'agent' : 'file')
    // Neither write takes an expected hash: compare again as close to the write as the code allows.
    if (hashText(await readText(path)) !== expectedDisk) throw new Error(CHANGED)
    if (target === 'agent') await writeAgentBody(this.d.agentsDir, path, after)
    // Only ~/.claude may be created: a project's folder exists already (a stored path is never trusted to make one).
    else await writeClaudeMd(path, after, target === 'everyone')
    if (batch) {
      if (!batch.initialHashes.has(path)) batch.initialHashes.set(path, hash)
      batch.currentHashes.set(path, hashText(after))
    }
    return { target, path, before, after, at }
  }

  private async doUndo(id: string): Promise<void> {
    const at = this.d.now()
    const p = (await this.d.store.read()).proposals.find((x) => x.id === id)
    if (!p || p.status === 'pending') throw new Error(GONE)
    if (p.status === 'dismissed') {
      if (at - (p.decidedAt ?? 0) > COACH_DISMISS_UNDO_MS) throw new Error(TOO_LATE)
      return this.pend(id, at, FAILED)
    }
    const a = p.applied
    // before/after are dropped once the window has passed, so a missing one means the same as an expired one.
    if (!a || at - a.at > COACH_UNDO_MS || a.before === undefined || a.after === undefined) throw new Error(TOO_LATE)
    try {
      // The stored path is only a claim (coach.json syncs between machines): it must be where this target's file is now.
      if (a.target !== 'memory' && a.path !== (await this.expectedPath(p, a.target))) throw new Error(CHANGED_SINCE)
      await this.revert(p.agent, a as Applied & { before: string | null; after: string })
    } catch (err) {
      throw clean(err, [CHANGED_SINCE])
    }
    await this.pend(id, at, NOT_RECORDED)
  }

  /** Where a file target's file is now; null when its agent is gone. (A memory's path is a file name, checked in revert().) */
  private async expectedPath(p: CoachProposal, target: CoachTarget): Promise<string | null> {
    const ctx = await this.context(p, await this.d.agents())
    return ctx ? this.pathOf(target, ctx) : null
  }

  private async revert(agent: string, a: Applied & { before: string | null; after: string }): Promise<void> {
    if (a.target === 'memory') {
      if (basename(a.path) !== a.path) throw new Error(CHANGED_SINCE)
      const path = join(this.d.memory.dirOf(agent), a.path)
      const st = await fs.stat(path).catch(() => null)
      if (!st || (await readText(path)) !== a.after) throw new Error(CHANGED_SINCE)
      await this.d.memory.remove(agent, a.path, st.mtimeMs)
      return
    }
    if ((await readText(a.path)) !== a.after) throw new Error(CHANGED_SINCE)
    if (a.target === 'agent') await writeAgentBody(this.d.agentsDir, a.path, a.before!)
    // A file the apply created goes again rather than staying as an empty one.
    else if (a.before === null) await fs.rm(a.path, { force: true })
    else await writeClaudeMd(a.path, a.before, a.target === 'everyone')
  }

  private async pend(id: string, at: number, failure: string): Promise<void> {
    try {
      await this.d.store.mutate((f) => ({
        ...f,
        proposals: f.proposals.map((x) => {
          if (x.id !== id) return x
          const { decidedAt: _d, applied: _a, ...rest } = x
          return { ...rest, status: 'pending', updatedAt: at }
        })
      }))
    } catch {
      throw new Error(failure)
    }
  }
}

/** A project path read from coach.json, for a chat that is gone: only a CLAUDE.md whose folder exists is believed. */
async function storedProject(path: string | undefined): Promise<string | null> {
  if (path === undefined || !isAbsolute(path) || basename(path) !== 'CLAUDE.md') return null
  const isDir = await fs.stat(dirname(path)).then(
    (s) => s.isDirectory(),
    () => false
  )
  return isDir ? path : null
}

/** Pending duplicates (same scope and rule, made on two machines) collapse to the oldest; the rest are marked dismissed (no decidedAt: not an Undo the user made). */
function collapse(f: CoachFile, at: number): CoachFile | null {
  const first = new Map<string, CoachProposal>()
  for (const p of [...f.proposals].sort((a, b) => a.createdAt - b.createdAt)) {
    if (p.status === 'pending' && !first.has(dupKey(p))) first.set(dupKey(p), p)
  }
  const extra = f.proposals.filter((p) => p.status === 'pending' && first.get(dupKey(p)) !== p)
  if (extra.length === 0) return null
  const drop = new Set(extra)
  return { ...f, proposals: f.proposals.map((p) => (drop.has(p) ? { ...p, status: 'dismissed', updatedAt: at } : p)) }
}

// Only the fixed sentences reach a client: anything else (an fs error names a path) becomes one generic sentence.
function clean(err: unknown, allowed: string[]): Error {
  if (err instanceof Error && (allowed.includes(err.message) || err.message === GONE)) return err
  return new Error(FAILED)
}

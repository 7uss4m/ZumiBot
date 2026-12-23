import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { splitLines } from '@zumibot/shared/lineDiff'
import { lineageRuns, traceLines, type LineageFile, type LineageOrigin, type LineageStep } from '@zumibot/shared/lineage'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import type { ChangeStep } from '@zumibot/shared/files'
import type { UsageRecord } from '@zumibot/shared/usageReport'
import { turnContainingItem } from '../xray/xrayService'
import { replyCosts, replyCostTotal } from '../xray/replyCosts'
import type { GitChangesService } from '../git/changes'
import type { Git } from '../git/git'
interface Deps {
  chats: { get(id: string): Promise<ChatMeta | null>; list(): Promise<ChatMeta[]>; loadItems(id: string): Promise<ChatItem[]> }
  git: Git
  changes: GitChangesService
  snapshots: { read(chatId: string, id: string): Promise<string | null> }
  usage: { all(): readonly UsageRecord[] }
}
interface RecordStep {
  order: number
  chatId: string
  path: string
  step: Pick<ChangeStep, 'id' | 'itemId' | 'ts' | 'agent' | 'subagent' | 'op' | 'before' | 'after' | 'why'>
  restore: boolean
}
const inside = (root: string, path: string): boolean => {
  const rel = relative(root, path)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}
// Git's own names use `/` on every system; Windows' `relative` answers with `\`.
const relName = (root: string, path: string): string => relative(root, path).split(sep).join('/')
const changeKey = (r: RecordStep): string => JSON.stringify([r.step.id, r.step.ts, r.path])
const refuse = (): never => {
  throw new Error('This file cannot be opened.')
}
export class LineageService {
  private readonly index = new Map<string, RecordStep[]>()
  private readonly byPath = new Map<string, RecordStep[]>()
  private building: Promise<void> | null = null
  constructor(private readonly d: Deps) {}
  invalidate(): void {
    this.index.clear()
    this.byPath.clear()
  }
  note(id: string, items?: readonly ChatItem[]): void {
    for (const path of new Set(this.index.get(id)?.map((r) => r.path) ?? [])) {
      const kept = this.byPath.get(path)?.filter((r) => r.chatId !== id) ?? []
      if (kept.length) this.byPath.set(path, kept)
      else this.byPath.delete(path)
    }
    if (!items) {
      this.index.delete(id)
      return
    }
    const records: RecordStep[] = []
    for (const item of items) {
      if ((item.type !== 'tool' && item.type !== 'notice') || !item.changes) continue
      for (const change of item.changes) {
        const { id: changeId, ts, op, before, after, why, subagent } = change
        records.push({
          order: records.length,
          chatId: id,
          path: change.path,
          restore: item.type === 'notice',
          step: {
            id: changeId,
            itemId: item.id,
            ts,
            op,
            before,
            after,
            why,
            subagent,
            agent: item.type === 'tool' ? item.agent : undefined
          }
        })
      }
    }
    this.index.set(id, records)
    for (const record of records) {
      const entries = this.byPath.get(record.path)
      if (entries) entries.push(record)
      else this.byPath.set(record.path, [record])
    }
  }
  private build(): Promise<void> {
    return (this.building ??= (async () => {
      const metas = (await this.d.chats.list()).filter((m) => !m.embed)
      const visible = new Set(metas.map((m) => m.id))
      for (const id of this.index.keys()) if (!visible.has(id)) this.note(id)
      for (const meta of metas) {
        if (this.index.has(meta.id)) continue
        try {
          const items = await this.d.chats.loadItems(meta.id)
          if (!this.index.has(meta.id)) this.note(meta.id, items)
        } catch {
          if (!this.index.has(meta.id)) this.note(meta.id, [])
          console.error('lineage index: skipped unreadable chat')
        }
        await setImmediate()
      }
    })().finally(() => {
      this.building = null
    }))
  }
  private async where(chatId: string) {
    const meta = await this.d.chats.get(chatId)
    if (!meta || meta.embed) return refuse()
    const at = await this.d.changes.where(meta, () => this.d.chats.loadItems(chatId), false)
    return { meta, root: at?.top ?? meta.cwd, repo: at?.commonDir ?? null }
  }
  private async listed(root: string, repo: string | null): Promise<string[]> {
    let paths: string[]
    if (repo) {
      paths = (await this.d.git(['--no-optional-locks', 'ls-files', '-co', '--exclude-standard', '-z'], root, { timeoutMs: 5000 })).stdout
        .split('\0')
        .filter(Boolean)
      const ignored = new Set(
        (await this.d.git(['--no-optional-locks', 'ls-files', '-ci', '--exclude-standard', '-z'], root, { timeoutMs: 5000 })).stdout.split(
          '\0'
        )
      )
      paths = paths.filter((p) => !ignored.has(p))
    } else {
      await this.build()
      paths = [...this.byPath.keys()].filter((path) => inside(root, path)).map((path) => relName(root, path))
    }
    paths = [...new Set(paths)].sort()
    return paths
  }
  async files(chatId: string): Promise<{ paths: string[]; cut: boolean; root: string }> {
    const { root, repo } = await this.where(chatId)
    const paths = await this.listed(root, repo)
    return { root, paths: paths.slice(0, 20000), cut: paths.length > 20000 }
  }
  async file(chatId: string, path: string): Promise<LineageFile> {
    if (isAbsolute(path) || path.split(/[\\/]/).includes('..')) return refuse()
    const { root, repo } = await this.where(chatId)
    if (!(await this.listed(root, repo)).includes(path)) return refuse()
    const abs = resolve(root, path)
    const [realRoot, real, stat] = await Promise.all([
      realpath(root).catch(() => ''),
      realpath(abs).catch(() => ''),
      lstat(abs).catch(() => null)
    ])
    if (!realRoot || !real || !inside(realRoot, real) || !stat?.isFile() || stat.size > 1024 * 1024) return refuse()
    const bytes = await readFile(real).catch(() => null)
    if (!bytes) return refuse()
    if (bytes.length > 1024 * 1024 || bytes.includes(0)) return refuse()
    const text = bytes.toString('utf8')
    const metas = (await this.d.chats.list()).filter((m) => !m.embed)
    const byId = new Map(metas.map((m) => [m.id, m]))
    const roots = new Set([root])
    if (repo) {
      const out = await this.d.git(['--no-optional-locks', 'worktree', 'list', '--porcelain'], root, { timeoutMs: 5000 })
      for (const line of out.stdout.split('\n')) if (line.startsWith('worktree ')) roots.add(resolve(line.slice(9)))
      for (const m of metas) if (m.worktree && roots.has(resolve(m.worktree.source))) roots.add(resolve(m.worktree.root))
    }
    const names = new Set([path])
    if (repo)
      try {
        const out = await this.d.git(['--no-optional-locks', 'log', '--follow', '--format=', '--name-status', '-z', '--', path], root, {
          timeoutMs: 3000
        })
        const parts = out.stdout.split('\0')
        for (let i = 0; i < parts.length; i++)
          if (/^\s*R\d+$/.test(parts[i]!)) {
            names.add(parts[i + 1]!)
            names.add(parts[i + 2]!)
            i += 2
          }
      } catch {
        /* Renames are optional evidence. */
      }
    const sortedRoots = [...roots].sort((a, b) => b.length - a.length)
    const mapPath = (p: string): { root: string; rel: string } | null => {
      const at = sortedRoots.find((r) => inside(r, p))
      if (!at) return null
      let rel = relName(at, p),
        mappedRoot = at
      const removed = /^(\.claude\/worktrees\/[^/]+)\/(.+)$/.exec(rel)
      if (removed) {
        mappedRoot = resolve(at, removed[1]!)
        rel = removed[2]!
      }
      return { root: mappedRoot, rel }
    }
    await this.build()
    for (const recorded of this.byPath.keys()) {
      const mapped = mapPath(recorded)
      if (mapped && names.has(mapped.rel)) roots.add(mapped.root)
    }
    const records = [...roots]
      .flatMap((checkout) => [...names].flatMap((name) => this.byPath.get(resolve(checkout, name)) ?? []))
      .filter((r) => byId.has(r.chatId) && (repo !== null || r.path === abs))

    // Fork copies retain change ids. Prefer an ancestor that still holds the change.
    const depth = (id: string): number => {
      const seen = new Set<string>()
      let m = byId.get(id)
      while (m?.forkedFrom && !seen.has(m.id)) {
        seen.add(m.id)
        m = byId.get(m.forkedFrom.chatId)
      }
      return seen.size
    }
    records.sort((a, b) => depth(a.chatId) - depth(b.chatId) || a.step.ts - b.step.ts || a.order - b.order)
    const unique = [
      ...new Map(
        records
          .slice()
          .reverse()
          .map((r) => [changeKey(r), r])
      ).values()
    ].reverse()
    const limited = (missingCopies: number): LineageFile => ({
      path,
      text,
      runs: lineageRuns(splitLines(text).map(() => ({ unknown: 'limit' }))),
      origins: [],
      missingCopies
    })
    if (unique.length > 200)
      return limited(
        unique.filter((r) => (!r.step.after && r.step.why?.after !== 'deleted') || (!r.step.before && r.step.op !== 'create')).length
      )
    const copies = new Map<string, { text: string | null; missing: boolean }>()
    let copyChars = 0,
      overLimit = false,
      missingCopies = 0
    const snapshot = async (chatId: string, id: string) => {
      const cached = copies.get(id)
      if (cached) return cached
      const value = await this.d.snapshots.read(chatId, id)
      copyChars += value?.length ?? 0
      overLimit ||= copyChars > 16 * 1024 * 1024
      const kept = { text: overLimit ? null : value, missing: value === null }
      copies.set(id, kept)
      return kept
    }
    const steps: LineageStep[] = []
    for (const r of unique) {
      const p = mapPath(r.path)!,
        s = r.step
      const before = s.before
        ? await snapshot(r.chatId, s.before)
        : { text: s.op === 'create' && !s.why?.before ? '' : null, missing: s.op !== 'create' || !!s.why?.before }
      const after = s.after
        ? await snapshot(r.chatId, s.after)
        : { text: s.why?.after === 'deleted' ? '' : null, missing: s.why?.after !== 'deleted' }
      if (before.missing || after.missing) missingCopies++
      steps.push({
        ts: s.ts,
        root: p.rel === path ? p.root : `rename:${JSON.stringify([p.root, p.rel])}`,
        origin: changeKey(r),
        before: before.text,
        after: after.text,
        restore: r.restore
      })
    }
    if (overLimit) return limited(missingCopies)
    const traced = traceLines(text, root, steps)
    const used = new Set(traced.lines.flatMap((line) => ('origin' in line ? [line.origin] : [])))
    const itemCache = new Map<string, ChatItem[]>()
    const origins: LineageOrigin[] = []
    const usage = used.size ? this.d.usage.all() : []
    for (const r of unique) {
      const id = changeKey(r)
      if (!used.has(id)) continue
      const s = r.step
      const meta = byId.get(r.chatId)
      if (!meta) continue
      let items = itemCache.get(r.chatId)
      if (!items) {
        items = await this.d.chats.loadItems(r.chatId).catch(() => [])
        itemCache.set(r.chatId, items)
      }
      const at = items.findIndex((i) => i.id === s.itemId)
      if (at < 0) continue
      const agent = s.agent ?? meta.agentName
      const turn = turnContainingItem(items, s.itemId, agent)
      const turnItems = turn?.items ?? []
      const first = Math.min(...turnItems.map((i) => i.ts), turn?.before?.type === 'user' ? turn.before.ts : Infinity)
      const last = Math.max(...turnItems.map((i) => Math.max(i.ts, 'doneTs' in i ? (i.doneTs ?? 0) : 0)))
      const costs = turn ? replyCosts(usage, r.chatId, agent, first, last) : []
      const prompt = items
        .slice(0, at)
        .reverse()
        .find((i) => i.type === 'user' && !i.run && !i.steered)
      const models = [...new Set(costs.flatMap((c) => Object.keys(c.models)))]
      origins.push({
        id,
        chatId: r.chatId,
        title: meta.title,
        writable: !meta.asked && !meta.embed,
        room: !!meta.group,
        archived: (meta.archivedAt ?? 0) > (meta.unarchivedAt ?? 0),
        itemId: s.itemId,
        agent,
        subagent: s.subagent,
        ts: s.ts,
        prompt: prompt?.type === 'user' ? prompt.text.slice(0, 8000) : '',
        cost: replyCostTotal(costs),
        model: models.length === 1 ? models[0] : undefined
      })
    }
    return {
      path,
      text,
      runs: lineageRuns(traced.lines),
      origins: origins.filter((origin) => used.has(origin.id)),
      missingCopies: traced.missingCopies
    }
  }
}

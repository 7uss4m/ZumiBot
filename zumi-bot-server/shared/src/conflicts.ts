/** Maximum overlapping file paths sent per conflict pair; `count` holds the full overlap size. */
export const CONFLICT_FILES_MAX = 50

/** One live chat's changed files, as read since its start commit (or uncommitted if it has no base). */
export interface ChatFiles {
  chatId: string
  /** Common repository identifier (e.g. normalized git common dir or worktree.source). */
  repo: string
  /** Resolved worktree root folder; two chats with the same root share one checkout and do not conflict. */
  root?: string
  branch: string | null
  /** Repo-relative paths changed in this worktree. */
  files: string[]
  /** When the chat/worktree started (epoch ms); breaks ties in mergeOrder. */
  startedAt?: number
  /** Last activity time (epoch ms); picks the representative chat when several chats share one root. */
  updatedAt?: number
  /** Whether this chat is currently running; preferred as representative when several chats share one root. */
  inFlight?: boolean
}

/** Input to `mergeOrder`: either a full `ChatFiles` or its summary fields. */
export interface MergeOrderSide {
  chatId: string
  branch: string | null
  files?: readonly string[]
  fileCount?: number
  startedAt?: number
}

/** Pure recommendation of which branch should merge first and which should rebase after it lands. */
export interface MergeOrder {
  /** Chat id recommended to merge first. */
  first: string
  /** Chat id recommended to rebase after the first merges. */
  then: string
  firstBranch: string | null
  thenBranch: string | null
  /** Short human-readable explanation of why `first` goes first. */
  reason: string
}

/** One pairwise overlap between this chat's worktree and another live chat's worktree in the same repo. */
export interface ChatConflict {
  chatId: string
  otherChatId: string
  branch: string | null
  otherBranch: string | null
  /** Overlapping repo-relative paths, sorted lexicographically and capped at CONFLICT_FILES_MAX. */
  files: string[]
  /** Total number of overlapping files (may be greater than `files.length`). */
  count: number
  /** Total unique changed files in this chat. */
  fileCount: number
  /** Total unique changed files in the other chat. */
  otherFileCount: number
  /** Suggested merge order shared identically by both chats in the pair. */
  order: MergeOrder
}

/** Conflicts keyed by chat id; chats with no conflicts are omitted. */
export type ChatConflictMap = Record<string, ChatConflict[]>

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

function sideCount(s: MergeOrderSide): number {
  if (typeof s.fileCount === 'number') return s.fileCount
  if (s.files) return new Set(s.files).size
  return 0
}

/**
 * Pure suggestion of which branch should merge first.
 * Rule: fewer changed files overall merges first (smaller rebase surface for the other);
 * on a tie, the worktree created earlier merges first; on a full tie, deterministic by chatId.
 */
export function mergeOrder(a: MergeOrderSide, b: MergeOrderSide): MergeOrder {
  const countA = sideCount(a)
  const countB = sideCount(b)
  if (countA !== countB) {
    const [first, then, cFirst, cThen] = countA < countB ? [a, b, countA, countB] : [b, a, countB, countA]
    return {
      first: first.chatId,
      then: then.chatId,
      firstBranch: first.branch,
      thenBranch: then.branch,
      reason: `fewer changed files (${cFirst} vs ${cThen})`
    }
  }
  const timeA = a.startedAt ?? Number.POSITIVE_INFINITY
  const timeB = b.startedAt ?? Number.POSITIVE_INFINITY
  if (timeA !== timeB) {
    const [first, then] = timeA < timeB ? [a, b] : [b, a]
    return {
      first: first.chatId,
      then: then.chatId,
      firstBranch: first.branch,
      thenBranch: then.branch,
      reason: `same number of changed files (${countA}); started earlier`
    }
  }
  const [first, then] = cmp(a.chatId, b.chatId) <= 0 ? [a, b] : [b, a]
  return {
    first: first.chatId,
    then: then.chatId,
    firstBranch: first.branch,
    thenBranch: then.branch,
    reason: `same number of changed files (${countA})`
  }
}

/**
 * Picks which of two chats sharing the same conflicting root represents that root: larger overlap first,
 * then an active (inFlight) chat, then more recently updated, then earlier started, then chatId.
 */
function betterRootRep(cand: { conflict: ChatConflict; item: ChatFiles }, cur: { conflict: ChatConflict; item: ChatFiles }): boolean {
  if (cand.conflict.count !== cur.conflict.count) return cand.conflict.count > cur.conflict.count
  const candRun = cand.item.inFlight === true ? 1 : 0
  const curRun = cur.item.inFlight === true ? 1 : 0
  if (candRun !== curRun) return candRun > curRun
  const candUpd = cand.item.updatedAt ?? -1
  const curUpd = cur.item.updatedAt ?? -1
  if (candUpd !== curUpd) return candUpd > curUpd
  const candStart = cand.item.startedAt ?? Number.POSITIVE_INFINITY
  const curStart = cur.item.startedAt ?? Number.POSITIVE_INFINITY
  if (candStart !== curStart) return candStart < curStart
  return cmp(cand.item.chatId, cur.item.chatId) < 0
}

/**
 * Groups chats by repo and finds every pair in different worktree roots editing at least one common file.
 * Chats sharing the same `root` (e.g. a fork, clone or asked chat in one checkout) do not conflict with each other,
 * and a conflicting root is counted at most once per chat.
 */
export function findConflicts(list: readonly ChatFiles[]): Map<string, ChatConflict[]> {
  const result = new Map<string, ChatConflict[]>()
  const byRepo = new Map<string, { item: ChatFiles; set: Set<string> }[]>()

  for (const item of list) {
    if (item.files.length === 0) continue
    const set = new Set(item.files)
    let group = byRepo.get(item.repo)
    if (!group) {
      group = []
      byRepo.set(item.repo, group)
    }
    group.push({ item, set })
  }

  for (const group of byRepo.values()) {
    if (group.length < 2) continue
    // Keyed by chatId -> (otherRootKey -> best representative conflict) so the same root is never counted twice.
    const byChat = new Map<string, Map<string, { conflict: ChatConflict; item: ChatFiles }>>()

    const record = (mine: (typeof group)[number], other: (typeof group)[number], conflict: ChatConflict): void => {
      let byRoot = byChat.get(mine.item.chatId)
      if (!byRoot) {
        byRoot = new Map()
        byChat.set(mine.item.chatId, byRoot)
      }
      const rootKey = other.item.root !== undefined ? `root:${other.item.root}` : `chat:${other.item.chatId}`
      const cand = { conflict, item: other.item }
      const prev = byRoot.get(rootKey)
      if (!prev || betterRootRep(cand, prev)) byRoot.set(rootKey, cand)
    }

    for (let i = 0; i < group.length; i++) {
      const a = group[i]!
      for (let j = i + 1; j < group.length; j++) {
        const b = group[j]!
        if (a.item.chatId === b.item.chatId) continue
        // Two chats pointing at the same worktree root share one folder; not a cross-worktree conflict.
        if (a.item.root !== undefined && b.item.root !== undefined && a.item.root === b.item.root) continue

        const [small, big] = a.set.size <= b.set.size ? [a.set, b.set] : [b.set, a.set]
        const overlap: string[] = []
        for (const f of small) {
          if (big.has(f)) overlap.push(f)
        }
        if (overlap.length === 0) continue
        overlap.sort(cmp)
        const files = overlap.slice(0, CONFLICT_FILES_MAX)
        const count = overlap.length
        const order = mergeOrder(
          { chatId: a.item.chatId, branch: a.item.branch, fileCount: a.set.size, startedAt: a.item.startedAt },
          { chatId: b.item.chatId, branch: b.item.branch, fileCount: b.set.size, startedAt: b.item.startedAt }
        )

        record(a, b, {
          chatId: a.item.chatId,
          otherChatId: b.item.chatId,
          branch: a.item.branch,
          otherBranch: b.item.branch,
          files,
          count,
          fileCount: a.set.size,
          otherFileCount: b.set.size,
          order
        })
        record(b, a, {
          chatId: b.item.chatId,
          otherChatId: a.item.chatId,
          branch: b.item.branch,
          otherBranch: a.item.branch,
          files,
          count,
          fileCount: b.set.size,
          otherFileCount: a.set.size,
          order
        })
      }
    }

    for (const [chatId, byRoot] of byChat) {
      const rows = [...byRoot.values()].map((e) => e.conflict)
      let existing = result.get(chatId)
      if (!existing) {
        existing = []
        result.set(chatId, existing)
      }
      existing.push(...rows)
    }
  }

  for (const rows of result.values()) {
    rows.sort((x, y) => y.count - x.count || cmp(x.otherChatId, y.otherChatId))
  }
  return result
}

/** Converts `findConflicts` output to a plain JSON-serializable map with sorted chat keys. */
export function conflictsRecord(map: ReadonlyMap<string, ChatConflict[]>): ChatConflictMap {
  const out: ChatConflictMap = {}
  for (const chatId of [...map.keys()].sort(cmp)) {
    const rows = map.get(chatId)
    if (rows && rows.length > 0) out[chatId] = rows
  }
  return out
}

/** Stable string key for comparing two conflict snapshots so unchanged passes do not broadcast. */
export function conflictsKey(conflicts: ChatConflictMap): string {
  const keys = Object.keys(conflicts).sort(cmp)
  const parts: string[] = []
  for (const k of keys) {
    const rows = conflicts[k]
    if (!rows || rows.length === 0) continue
    parts.push(
      `${k}:` +
        rows
          .map(
            (r) =>
              `${r.otherChatId}|${r.branch ?? ''}|${r.otherBranch ?? ''}|${r.count}|${r.fileCount}|${r.otherFileCount}|${r.order.first}|${r.files.join(',')}`
          )
          .join(';')
    )
  }
  return parts.join('\n')
}

import type { BranchNode, BranchStep, BranchTree, ChatItem, ChatMeta } from '@zumibot/shared/types'
import { withoutBoard } from '@zumibot/shared/whiteboard'
import { switchTo, type Versions } from './versions'

// The branch map (docs/architecture/branch-map.md): a chat family's forks and every version of its edited messages, as
// one tree. Pure: the caller loads the chats.

export interface BranchChat {
  meta: ChatMeta
  items: ChatItem[]
  versions: Versions
}

const LABEL_MAX = 60

function label(text: string): string {
  const line = withoutBoard(text).replace(/\s+/g, ' ').trim()
  if (line === '') return '(no text)'
  return line.length > LABEL_MAX ? `${line.slice(0, LABEL_MAX - 1)}…` : line
}

const stepKey = (chatId: string, path: readonly BranchStep[]): string =>
  path.length === 0 ? chatId : `${chatId}/${path.map((s) => `${s.root}:${s.index}`).join('/')}`

const rootOf = (it: ChatItem): string | null => (it.type === 'user' ? (it.versions?.root ?? it.id) : null)

interface ChatWalk {
  nodes: BranchNode[]
  /** Item id to the node whose branch holds it. */
  holder: Map<string, string>
  /** A version's own message id to its node: a fork at that message starts before it, so it hangs from the node's parent. */
  starts: Map<string, BranchNode>
  /** The deepest branch the chat shows. */
  shown: string
}

/** The chat's own version tree under its chat node, walking the shown items and every stored version's tail. */
function walkChat(c: BranchChat, chatNode: BranchNode): ChatWalk {
  const w: ChatWalk = { nodes: [], holder: new Map(), starts: new Map(), shown: chatNode.key }
  const walk = (line: readonly ChatItem[], parent: string, path: BranchStep[], onScreen: boolean): void => {
    for (let p = 0; p < line.length; p++) {
      const it = line[p]
      const set = it.type === 'user' && it.versions ? c.versions[it.versions.root] : undefined
      if (it.type !== 'user' || !it.versions || !set) {
        w.holder.set(it.id, parent)
        continue
      }
      const root = it.versions.root
      const shown = it.versions.index
      // An empty slot other than the shown one is stale (a branch whose items were never written): nobody can step to it.
      const slots = set.list
        .map((slot, i) => (i === shown ? { user: it, tail: line.slice(p + 1), i } : slot ? { ...slot, i } : null))
        .filter((s) => s !== null)
      for (const s of slots) {
        const step = [...path, { root, index: s.i }]
        const on = onScreen && s.i === shown
        const node: BranchNode = {
          key: stepKey(c.meta.id, step),
          parent,
          chatId: c.meta.id,
          kind: 'version',
          label: label(s.user.text),
          path: step,
          index: s.i,
          count: set.list.length,
          onScreen: on,
          at: s.user.ts
        }
        w.nodes.push(node)
        w.holder.set(s.user.id, node.key)
        w.starts.set(s.user.id, node)
        if (on) w.shown = node.key
        walk(s.tail, node.key, step, on)
      }
      return
    }
  }
  walk(c.items, chatNode.key, [], true)
  return w
}

/** The family the chat belongs to: up its forkedFrom links to the first chat, then every fork down from there. */
export function familyOf(chatId: string, all: readonly ChatMeta[]): ChatMeta[] {
  const byId = new Map(all.map((m) => [m.id, m]))
  let top = byId.get(chatId)
  if (!top) return []
  const climbed = new Set([top.id])
  for (let up = byId.get(top.forkedFrom?.chatId ?? ''); up && !climbed.has(up.id); up = byId.get(up.forkedFrom?.chatId ?? '')) {
    climbed.add(up.id)
    top = up
  }
  const kids = new Map<string, ChatMeta[]>()
  for (const m of all) {
    const from = m.forkedFrom?.chatId
    if (from === undefined || from === m.id) continue
    kids.set(from, [...(kids.get(from) ?? []), m])
  }
  const out: ChatMeta[] = []
  const seen = new Set<string>()
  const queue = [top]
  while (queue.length > 0) {
    const m = queue.shift()!
    if (seen.has(m.id)) continue
    seen.add(m.id)
    out.push(m)
    queue.push(...(kids.get(m.id) ?? []).sort((a, b) => a.createdAt - b.createdAt))
  }
  return out
}

/** The tree of a family (from familyOf, first chat first), focused on the branch `focusChatId` shows. */
export function buildBranchTree(family: readonly BranchChat[], focusChatId: string): BranchTree {
  const nodes: BranchNode[] = []
  const walks = new Map<string, ChatWalk>()
  for (const c of family) {
    const src = c.meta.forkedFrom ? walks.get(c.meta.forkedFrom.chatId) : undefined
    let parent: string | null = null
    if (src && c.meta.forkedFrom) {
      const at = c.meta.forkedFrom.itemId
      const start = src.starts.get(at)
      // A fork at a user message holds what came before it; at a reply, the reply's own branch.
      parent = start ? start.parent : (src.holder.get(at) ?? c.meta.forkedFrom.chatId)
    }
    const archived = c.meta.archivedAt !== undefined && c.meta.archivedAt > (c.meta.unarchivedAt ?? 0)
    const chatNode: BranchNode = {
      key: c.meta.id,
      parent,
      chatId: c.meta.id,
      kind: 'chat',
      label: c.meta.title || 'Untitled chat',
      path: [],
      onScreen: true,
      ...(archived ? { archived: true as const } : {}),
      at: c.meta.createdAt
    }
    const w = walkChat(c, chatNode)
    walks.set(c.meta.id, w)
    nodes.push(chatNode, ...w.nodes)
  }
  return { nodes, focus: walks.get(focusChatId)?.shown ?? focusChatId }
}

/** The visible user item of a version set, by its first version's id. */
function shownOf(items: readonly ChatItem[], root: string): Extract<ChatItem, { type: 'user' }> | undefined {
  return items.find((it): it is Extract<ChatItem, { type: 'user' }> => rootOf(it) === root)
}

/** What a chat would show after stepping down the path, worked out on copies: nothing is stored. */
export function branchLine(items: readonly ChatItem[], versions: Versions, path: readonly BranchStep[]): ChatItem[] {
  let cur = { items: items as ChatItem[], versions }
  for (const s of path) {
    const it = shownOf(cur.items, s.root)
    if (!it) throw new Error('Branch not found')
    if ((it.versions?.index ?? 0) === s.index) continue
    cur = switchTo(cur.items, cur.versions, it.id, s.index)
  }
  return cur.items
}

/** The first switch the path still needs (the message as it shows now, and the version to show); null once it shows. */
export function nextSwitch(items: readonly ChatItem[], path: readonly BranchStep[]): { itemId: string; index: number } | null {
  for (const s of path) {
    const it = shownOf(items, s.root)
    if (!it) throw new Error('Branch not found')
    if ((it.versions?.index ?? 0) !== s.index) return { itemId: it.id, index: s.index }
  }
  return null
}

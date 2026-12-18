import type { BranchNode, BranchTree, ChatItem } from '@zumibot/shared/types'

/** One row of the drawn map: the node, how deep it sits, and which ancestor rails still run past it. */
export interface BranchRow {
  node: BranchNode
  depth: number
  /** For each depth above this row's: a sibling still follows there, so the rail keeps going. */
  rails: boolean[]
  last: boolean // the last child of its parent: its elbow ends the rail
  onPath: boolean // on the way from the top to the focused branch
  focus: boolean
}

/** The tree as rows, depth first: versions in index order, then forks by age, as the server lists them. */
export function branchRows(tree: BranchTree): BranchRow[] {
  const kids = new Map<string | null, BranchNode[]>()
  for (const n of tree.nodes) kids.set(n.parent, [...(kids.get(n.parent) ?? []), n])
  const byKey = new Map(tree.nodes.map((n) => [n.key, n]))
  const onPath = new Set<string>()
  for (let k: string | null | undefined = tree.focus; k; k = byKey.get(k)?.parent) onPath.add(k)
  const rows: BranchRow[] = []
  const seen = new Set<string>()
  const walk = (parent: string | null, depth: number, rails: boolean[]): void => {
    const list = kids.get(parent) ?? []
    list.forEach((node, i) => {
      if (seen.has(node.key)) return
      seen.add(node.key)
      const last = i === list.length - 1
      rows.push({ node, depth, rails, last, onPath: onPath.has(node.key), focus: node.key === tree.focus })
      walk(node.key, depth + 1, [...rails, !last])
    })
  }
  walk(null, 0, [])
  // A node whose parent is missing (never sent, but cheap to guard) still shows, at the top.
  for (const n of tree.nodes) if (!seen.has(n.key)) rows.push({ node: n, depth: 0, rails: [], last: true, onPath: false, focus: false })
  return rows
}

/** How many branches the map holds beyond the one line a chat with no edits or forks has. */
export function branchCount(tree: BranchTree): number {
  const parents = new Set(tree.nodes.map((n) => n.parent))
  return tree.nodes.filter((n) => !parents.has(n.key)).length
}

/** Ticking a branch for Compare: two at most, the oldest pick drops out for a third. */
export function toggleCompare(picked: readonly string[], key: string): string[] {
  if (picked.includes(key)) return picked.filter((k) => k !== key)
  return [...picked, key].slice(-2)
}

/** The node's short tag: v2/3 for a version, Fork or Start for a chat. */
export function nodeTag(n: BranchNode): string {
  if (n.kind === 'version') return `v${(n.index ?? 0) + 1}/${n.count ?? 1}`
  return n.parent === null ? 'Start' : 'Fork'
}

/** Clicking a node: the chat to open (when not the one on screen) and the versions to switch to there. */
export function jumpOf(n: BranchNode, shownChatId: string): { open: string | null; path: BranchNode['path'] } {
  return { open: n.chatId === shownChatId ? null : n.chatId, path: n.path }
}

export type CompareRow = Extract<ChatItem, { type: 'user' | 'assistant' }>

const said = (it: ChatItem): it is CompareRow => (it.type === 'user' || it.type === 'assistant') && !(it.type === 'user' && it.run)

/**
 * Two branches side by side: the messages both share from the start (a fork copies its source's items under the same
 * ids, and versions share everything before the edited message), then what each says after they split.
 */
export function compareBranches(
  a: readonly ChatItem[],
  b: readonly ChatItem[]
): { shared: number; left: CompareRow[]; right: CompareRow[] } {
  const l = a.filter(said)
  const r = b.filter(said)
  let shared = 0
  while (shared < l.length && shared < r.length && l[shared].id === r[shared].id) shared++
  return { shared, left: l.slice(shared), right: r.slice(shared) }
}

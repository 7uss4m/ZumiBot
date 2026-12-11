/** The Side questions panel's open thread tabs: root ids in tab order. The list is a fixed tab of its own, not in here. */

/** Adds a thread's tab at the end; one already open keeps its place. */
export function addSideTab(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? [...ids] : [...ids, id]
}

/**
 * Closes a tab. The tab shown next is the active one unless that was closed: then its right neighbour, else its left, else the
 * list (null).
 */
export function closeSideTab(ids: readonly string[], id: string, active: string | null): { ids: string[]; active: string | null } {
  const at = ids.indexOf(id)
  if (at < 0) return { ids: [...ids], active }
  const rest = ids.filter((x) => x !== id)
  if (active !== id) return { ids: rest, active }
  return { ids: rest, active: rest[at] ?? rest[at - 1] ?? null }
}

/**
 * Drops tabs whose thread went away (a rerun, a deleted chat's sync). Only ids once seen in the list go: a thread just asked
 * may not be listed yet.
 */
export function pruneSideTabs(ids: readonly string[], live: ReadonlySet<string>, seen: ReadonlySet<string>): string[] {
  return ids.filter((id) => live.has(id) || !seen.has(id))
}

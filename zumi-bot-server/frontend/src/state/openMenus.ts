// One dropdown open at a time. A menu's toggle stops mousedown propagation (so its own click lands), which also
// hides the click from every other open menu's outside-click listener; opening a menu closes the rest here instead.
// A menu opened from inside another (e.g. a select inside a popover) passes its anchor so the enclosing menu stays open.
interface Entry {
  close: () => void
  contains?: (node: Node) => boolean
}

const open = new Set<Entry>()

/**
 * Registers an open menu's close function; closes every other open menu except any whose `contains` holds the new
 * menu's `anchor`. Returns the unregister function.
 */
export function claimMenu(close: () => void, opts?: { anchor?: Node | null; contains?: (node: Node) => boolean }): () => void {
  const anchor = opts?.anchor ?? null
  for (const other of [...open]) {
    if (other.close === close) continue
    if (anchor && other.contains?.(anchor)) continue
    other.close()
  }
  const entry: Entry = { close, contains: opts?.contains }
  open.add(entry)
  return () => {
    open.delete(entry)
  }
}

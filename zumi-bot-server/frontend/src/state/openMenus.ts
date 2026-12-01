// One dropdown open at a time. A menu's toggle stops mousedown propagation (so its own click lands), which also
// hides the click from every other open menu's outside-click listener; opening a menu closes the rest here instead.
const open = new Set<() => void>()

/** Registers an open menu's close function; closes every other open menu. Returns the unregister function. */
export function claimMenu(close: () => void): () => void {
  for (const other of [...open]) if (other !== close) other()
  open.add(close)
  return () => {
    open.delete(close)
  }
}

// Whether the column beside the rail is hidden on a wide window. A view preference of this device, so it lives in
// localStorage, not on the server.
const KEY = 'zumibot.sidebarCollapsed'

export function loadSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export function saveSidebarCollapsed(collapsed: boolean): void {
  try {
    if (collapsed) localStorage.setItem(KEY, '1')
    else localStorage.removeItem(KEY)
  } catch {
    // storage unavailable: the choice just isn't remembered
  }
}

/** Ctrl+B (Cmd+B on a Mac). */
export function isSidebarKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): boolean {
  return e.key.toLowerCase() === 'b' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey
}

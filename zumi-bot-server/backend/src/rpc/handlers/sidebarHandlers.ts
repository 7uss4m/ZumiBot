import { parseLayout, type SidebarLayout } from '@zumibot/shared/sidebarLayout'
import type { AreaHandlers, HandlerDeps } from './deps'

export type SidebarHandlerDeps = Pick<HandlerDeps, 'sidebar' | 'sidebarChanged'>

function layout(v: unknown): SidebarLayout {
  const l = parseLayout(v)
  if (!l) throw new TypeError('layout must be a sidebar layout')
  return l
}

/** The sidebar:* RPC methods: the sidebar layout. */
export function createSidebarHandlers(d: SidebarHandlerDeps): AreaHandlers {
  const { sidebar } = d
  return {
    'sidebar:get': () => sidebar.get(),
    'sidebar:save': async (v) => {
      // A layout with no `pinned` field comes from a tab older than pins: keep what is stored.
      const pinless = typeof v === 'object' && v !== null && !('pinned' in v)
      const saved = await sidebar.save(layout(v), pinless)
      d.sidebarChanged(saved)
      return saved
    }
  }
}

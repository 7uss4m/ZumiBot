import { useEffect, useState } from 'react'
import type { SectionList, SidebarLayout } from '@zumibot/shared/sidebarLayout'
import { api } from './api'

interface LayoutApi {
  get(): Promise<SidebarLayout>
  save(next: SidebarLayout): Promise<SidebarLayout>
  onChanged(cb: (stored: SidebarLayout) => void): () => void
}

export interface StoredLayout {
  /** Null until it loads. */
  layout: SidebarLayout | null
  save: (next: SidebarLayout) => void
}

const listApi = (list: SectionList): LayoutApi => ({
  get: () => api.sections.get(list),
  save: (next) => api.sections.save(list, next),
  onChanged: (cb) => api.sections.onChanged((changed, layout) => changed === list && cb(layout))
})

/** The Agents sidebar's sections, order and pins. */
export const useSidebarLayout = (quiet: (e: unknown) => void): StoredLayout => useStoredLayout(() => api.sidebar, quiet)

/** The Routines or Workflows column's sections and order. `list` never changes for one caller. */
export const useListLayout = (list: SectionList, quiet: (e: unknown) => void): StoredLayout => useStoredLayout(() => listApi(list), quiet)

/**
 * A column's layout the server keeps (null until it loads), reloaded on every connect and kept in step with the other
 * tabs. A save shows at once; until the layout has loaded there is nothing to build a save on, so none is sent.
 */
function useStoredLayout(source: () => LayoutApi, quiet: (e: unknown) => void): StoredLayout {
  const [layout, setLayout] = useState<SidebarLayout | null>(null)
  // Built once: they only read refs, the api and `quiet` (stable in App).
  const [io] = useState(() => {
    const remote = source()
    let loaded = false
    // While this tab's saves are on their way, any other news is older than what it shows: the last answer settles it.
    let saving = 0
    const load = (): void => {
      remote.get().then((stored) => {
        if (saving > 0) return
        loaded = true
        setLayout(stored)
      }, quiet)
    }
    const save = (next: SidebarLayout): void => {
      if (!loaded) return
      setLayout(next)
      saving++
      remote.save(next).then(
        (stored) => {
          if (--saving === 0) setLayout(stored)
        },
        (e) => {
          if (--saving === 0) load()
          quiet(e)
        }
      )
    }
    const changed = (stored: SidebarLayout): void => {
      if (saving === 0 && loaded) setLayout(stored)
    }
    return { load, save, changed, onChanged: remote.onChanged }
  })

  useEffect(() => {
    const offChanged = io.onChanged(io.changed)
    const offStatus = api.connection.onStatus((s) => {
      if (s === 'connected') io.load()
    })
    return () => {
      offChanged()
      offStatus()
    }
  }, [io])

  return { layout, save: io.save }
}

import { keepKnown, parseLayout, SECTION_LISTS, type SectionList } from '@zumibot/shared/sidebarLayout'
import type { AreaHandlers, HandlerDeps } from './deps'

export type SectionsHandlerDeps = Pick<HandlerDeps, 'listSections' | 'routineStore' | 'workflowStore'>

function listOf(v: unknown): SectionList {
  const list = SECTION_LISTS.find((x) => x === v)
  if (!list) throw new TypeError('list must be routines or workflows')
  return list
}

/** The sections:* RPC methods: the Routines and Workflows columns' own sections. */
export function createSectionsHandlers(d: SectionsHandlerDeps): AreaHandlers {
  const { listSections } = d
  return {
    'sections:get': (list) => listSections.get(listOf(list)),
    'sections:save': async (rawList, raw) => {
      const list = listOf(rawList)
      const layout = parseLayout(raw)
      if (!layout) throw new TypeError('layout must be a sections layout')
      // Deleted items leave the file here, so a delete needs no write of its own.
      const items = list === 'routines' ? await d.routineStore.list() : await d.workflowStore.list()
      return listSections.save(list, keepKnown(layout, new Set(items.map((x) => x.id))))
    }
  }
}

import type { SidebarLayout, SidebarSection } from '@zumibot/shared/sidebarLayout'
import { unassignedOrder } from './sidebarLayout'

export interface ListSectionView<R> {
  section: SidebarSection
  rows: R[]
}

/** Every item's id by name: the order of items the user never placed. */
export const listOrder = (items: readonly { id: string; name: string }[]): string[] =>
  [...items].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id)).map((x) => x.id)

/**
 * The Routines or Workflows column as it shows (docs/architecture/list-sections.md): `rows` is what the search and the watch
 * filter keep, `ids` every item (listOrder). A section whose items are all kept back is hidden; an empty one hides only in a
 * search, so a new section is there to drop into.
 */
export function listSectionsView<R extends { id: string }>(
  layout: SidebarLayout,
  ids: readonly string[],
  rows: readonly R[],
  searching: boolean
): { sections: ListSectionView<R>[]; unassigned: R[] } {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const known = new Set(ids)
  const pick = (keys: readonly string[]): R[] => keys.flatMap((k) => byId.get(k) ?? [])
  return {
    sections: layout.sections
      .map((section) => ({ section, rows: pick(section.items) }))
      .filter((s) => s.rows.length > 0 || (!searching && !s.section.items.some((k) => known.has(k)))),
    unassigned: pick(unassignedOrder(layout, ids))
  }
}

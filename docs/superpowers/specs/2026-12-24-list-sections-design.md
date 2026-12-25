# Sections in Routines and Workflows: design

Approved 2026-12-24.

**Why.** Both columns are flat lists; the user wants related routines kept together under a name of their own.

**What.** Separate sections for Routines and for Workflows, working like the Agents sidebar's: create, rename, collapse, reorder, delete, drag a row in or out, or use the row's ⋯ menu (also the phone's way). Deleting a section moves its items outside and deletes nothing. New items start outside; a duplicate lands right after its source; a watch an agent edits keeps its place. A search opens the matching sections and hides the rest. The watch filter hides a section only when it hides all of that section's items, so a new, empty section shows. A collapsed section shows a dot while something in it waits for approval.

**Approaches.**
- Picked: reuse the `SidebarLayout` shape, helpers and store, with one file per list (`routine-sections.json`, `workflow-sections.json`). Same behavior as Agents, no new layout logic.
- A section name on each routine: no empty sections, no order, and layout would enter version history.
- The same file as the Agents layout: a tab from before this would overwrite the new sections on save.

**Not in scope.** Sections shared by both lists; nested sections; agents or Zumi Bot placing items in sections.

# Plan

1. Shared: `placeAfterInLayout(l, key, after)` and `swapInLayout(l, from, to)` in `sidebarLayout.ts`; `SectionList` type. Tests in `shared/tests/sidebarLayout.test.ts`.
2. Backend: `SidebarStore(dataDir, file?)` with `placeAfter`/`swap`; `sections:get(list)`, `sections:save(list, layout)` (drops ids that no longer exist), event `sections:changed {list, layout}`; both `:duplicate` handlers place the copy; `WatchDeps.replaced`. Guest embed guard, backup (kept by default) and sync lists.
3. Frontend: `useSidebarLayout` made generic (`useStoredLayout`), pure `listSectionsView` in `state/listSections.ts`, drag helpers moved to `state/sectionDrag.ts`, `SectionedList.tsx` used by both columns.
4. Docs: `docs/architecture/list-sections.md`, data.md, user docs, CHANGELOG draft. An e2e check in `routines.e2e.mjs`.

**Review focus.** Ids of deleted items in a stored layout; a tab saving a layout made before another tab's delete; the watch filter hiding items during a drag (hidden ones keep their place); a list whose layout has not loaded; a malformed save.

# Column sections

The Routines and Workflows columns each have the user's own sections, working like the Agents sidebar's. Design: `docs/superpowers/specs/2026-12-24-list-sections-design.md`.

**Data.** Each list is a `SidebarLayout` (`shared/src/sidebarLayout.ts`) keyed by plain routine or workflow ids, `pinned` always empty, in a file of its own: `routine-sections.json`, `workflow-sections.json`. Apart from `sidebar.json`, so a tab from before them cannot drop them on a save. Both are in a backup and sync newest-wins.

**Server.** `core/store/listSections.ts` (`ListSections`) holds one `SidebarStore` per list and tells every tab after each change (`sections:changed`, `{list, layout}`). `sections:get(list)` and `sections:save(list, layout)` (`sectionsHandlers.ts`); a save drops ids whose item no longer exists, so deleting a routine or workflow writes nothing here and the client skips unknown ids until then. Two changes come from the server, and a failure of either is only logged: Duplicate puts the copy right after its source (`copied`), and `edit_watch`, which stores a new item, gives it the old one's place (`replaced`; not when the watch changes between routine and workflow, since it changes columns).

**Client.** `useListLayout(list)` (`useSidebarLayout.ts`) loads and saves as the Agents layout does. `SectionedList.tsx` draws both columns: `useSections` (the layout and the section being named), `NewSectionButton` in the header, then sections and the rest, with drag and drop (`sectionDrag.ts`, shared with `Sidebar.tsx`) and each row's ⋯ menu (`list-row-menu`), the only way on a touch screen. `state/listSections.ts` is pure: `listOrder` (by name, for items never placed) and `listSectionsView`.

**Rules.**
- Items never placed come first outside the sections, by name. The first move writes that list out, so its order is the user's from then on.
- A search (Routines only) opens every section with a match, hides the rest and stops dragging.
- The watch filter hides a section only when it hides all that section holds, so a new, empty one shows. A move under a filter leaves the hidden items where they are.
- A collapsed section shows the approval mark while any item in it, filtered out or not, has a waiting run.
- Deleting a section moves its items to the top of the rest.

Checked by `npm run e2e:sections`.

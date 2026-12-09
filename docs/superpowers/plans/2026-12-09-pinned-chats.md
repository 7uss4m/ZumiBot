# Pinned chats

Goal: a user can pin a chat (or room) from its sidebar menu. Pinned chats show at the very top of the sidebar, above
every user section and the unassigned list, inside one block called **Pinned** that looks exactly like an agent's
folder (same `folder` / `folder-line` / `folder-label` markup and CSS, a pin glyph in place of `FolderIcon`). A pinned
chat leaves its usual place (its agent folder or its room row) and shows only under Pinned. Unpin puts it back.

Repo: ZumiBot, worktree root. Read `CLAUDE.md` first. Node >= 22, npm workspaces. Do not commit.

## 1. Shared: store pins in the sidebar layout

File: `zumi-bot-server/shared/src/sidebarLayout.ts`

- Add `pinned: string[]` to `SidebarLayout`: chat ids, in display order (first = top). Doc comment says so.
- `emptyLayout()` returns `pinned: []`.
- `parseLayout`: `pinned` is optional on input (old stored files have none, and an old field of the same name from a
  dropped feature may hold anything). Keep it only when it is a string array; otherwise `[]`. Drop repeats and ids
  longer than 200 chars, cap at 100 entries. Update the comment that says pins are left out.
- `mapKeys` leaves `pinned` alone (it holds chat ids, not keys).
- `forgetChatInLayout(l, chatId)` also drops `chatId` from `pinned`. Spread `...l` so `pinned` is not lost.
- `placeFirstInSection` must keep `pinned` (spread `...l`).
- New pure helpers:
  - `pinChat(l, chatId): SidebarLayout` — puts `chatId` first in `pinned` (removing an earlier copy).
  - `unpinChat(l, chatId): SidebarLayout` — removes it.
- Tests: `zumi-bot-server/shared/tests/sidebarLayout.test.ts` — parse with/without/garbage `pinned`, repeats dropped,
  pin/unpin, forgetChat drops the pin, rename keeps pins. Fix any existing test that builds a layout literal and now
  misses `pinned` (search the repo: `rg "unassigned:" zumi-bot-server --glob '*.ts*'`).

Backend needs no new RPC: the layout is saved whole through the existing `sidebar:*` handler (`parseLayout`) and
`sidebarStore`. Check `backend/src/core/store/sidebarStore.ts` and `backend/src/rpc/handlers/sidebarHandlers.ts`
still compile and keep `pinned` (any place that rebuilds a layout object by hand must carry it). Deleting a chat
already calls `sidebar.forgetChat`, which now unpins it.

## 2. Frontend state (pure, tested)

File: `zumi-bot-server/frontend/src/state/sidebarLayout.ts`

- `SidebarView` gets `pinned: ChatMeta[]`: the pinned ids, in `layout.pinned` order, resolved against the `chats`
  passed in (the listed chats, so archived or deleted ones simply don't show), filtered by the search `query` the same
  way other rows are (`titleMatches` from `sidebarTree.ts`).
- `sidebarView` removes pinned chats from the chats it hands to `groupRows` / `buildTree`, so a pinned chat is not
  listed twice. An agent whose only chats are pinned still shows (as it does today with no chats).
- `moveItem`, `placeAfter` and anything else that rebuilds the layout keep `pinned` (spread).
- Tests in `zumi-bot-server/frontend/tests/state/` (find the existing sidebarLayout test file): pinned chat leaves its
  folder, order follows `layout.pinned`, archived/missing ids skipped, search filters pinned rows, pinned room leaves
  the group rows.

## 3. Sidebar UI

File: `zumi-bot-server/frontend/src/components/Sidebar.tsx`

- Chat menu (the one with `chat-menu-rename-ai`, `chat-menu-archive`): add **Pin to top** / **Unpin**
  (`data-testid="chat-menu-pin"`), near the top after Rename with AI. It calls
  `p.onLayoutChange(pinChat(layout, id))` / `unpinChat`. Add a `pin` glyph to `MenuIcon` if missing (find where
  `MenuIcon` names are defined; draw a simple 16x16 stroke pin matching the others).
- Render, as the first child of `.layout-list` (before `.user-sections`), when `view.pinned.length > 0`:

  ```tsx
  <div className={folded ? 'folder collapsed pinned' : 'folder pinned'} data-testid="pinned-folder">
    <div className="folder-line">
      <button className="folder-label" data-testid="pinned-toggle" aria-expanded=... onClick=toggle>
        <PinIcon /> <span className="folder-name">Pinned</span>  {/* + unread dot when folded, like folders */}
      </button>
    </div>
    {folderChats('pinned', view.pinned, 'Pinned', folded)}
  </div>
  ```

  Reuse `folderChats` so Show more, the collapsed rules and the unread dot behave as in folders. Fold state lives in
  the existing `collapsedFolders` set under key `'\npinned'` (cannot collide with `folderKey`). A search opens it, as
  for folders. Then a `list-divider` under it when anything follows.
- Rows under Pinned: a single chat renders with `chatRow`; a room (group chat) renders with the existing `groupRow`
  markup (reuse; pass `section` null). Since `folderChats` renders `chatRow`, extend it minimally (e.g. a row
  renderer param) rather than duplicate it. A pinned single chat row should show its agent's icon before the title
  (agent context is lost outside the agent block) — use the same avatar the sidebar uses elsewhere for an agent
  (look at `agentBlock` / `groupRow`). Keep it small.
- Pinned rows are not draggable into sections (they are not layout items). Leave drag code alone.
- Style: `zumi-bot-server/frontend/src/styles/` — find the `.folder` rules; `.folder.pinned` should need no or very
  few extra rules; it must look like a folder header in light and dark.

## 4. Docs

- `docs/architecture/ui.md`: add a short **Pinned chats** paragraph (where the sidebar/sections are described; grep
  "section" in that file and the docs index line for the sidebar) describing storage (`SidebarLayout.pinned`), the
  menu item, rendering and unpin-on-delete. `shared/tests/repoDocs.test.ts` caps CLAUDE.md size; don't touch CLAUDE.md.
- `docs/architecture/data.md`: if it describes the sidebar layout file's fields, add `pinned`.
- User docs: find the page in `zumi-bot-docs/src/content/docs` that explains sidebar sections/folders and add two
  lines on pinning. Add a CHANGELOG line under the unreleased/top section in the repo's style.

## 5. Verify

```bash
npm run typecheck
npx vitest run --project shared
npx vitest run --project frontend
npx vitest run --project backend -t sidebar
npm run lint
```

All must pass. Report files changed and command results.

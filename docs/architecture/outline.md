# Chat outline

The side panel's **Outline** (`OutlinePanel.tsx`, menu row `side-open-outline` with the count, side view `'outline'`) lists the messages the user sent in the chat: a click goes to one, and the row of the part on screen is marked. No model call, nothing stored.

**Rows (`shared/src/outline.ts`).** `outlineRows(items, chat, {start, query})` is pure and runs on both sides. A row is `{id, at, ts, text, card?}`; `at` is the message's index in the whole chat. In: typed messages, commands as typed, `/later`, messages sent into a running reply, comments on a card. Out: Run, check and goal messages (`run`), automatic ones (`auto`), another agent's (`from`), a guest's, and a workflow's (`sentByWorkflow`, `shared/src/workflowPrompt.ts`, the rule the chat's own sender line uses). The text is the first line with its Markdown stripped, cut by code points; a message with no text takes its files' names. The filter wants every word, anywhere in the full text or the file names.

**RPC.** `chats:outline(chatId, query?)` returns the shown branch's rows. It is not in the guest map, and `embedGuard.ts` refuses it for a website chat.

**Joining, not refetching.** The page holds only the newest items (`ITEMS_PAGE`), from index `start`. `useOutline` takes the server's rows before `start` and makes the rest from the loaded items (`joinRows`), so a sent message or a streaming reply asks for nothing. It asks again when the server's rows are of another branch (`prefixStale`), when the list was replaced (`listReplaced`: a version switch, a reload), and on reconnect. The store (`createOutlineStore`, `state/outline.ts`) counts only the newest answer for the chat still open. It is asked while the panel's menu shows too, for the count.

**The current row.** While the outline (or the menu) shows, `MessageList` gets `onReading` and tells it the last user message above a line a third of the way down: at most once a frame, by a binary search over the user messages (`lastAbove`). `null` means none of the loaded ones, so the reply on screen belongs to a prompt not loaded; `activeRow` turns either into a row by `at`. At the bottom it is the last message. A message just jumped to stays current until the list moves under it, since a short one near the end cannot reach the line. The reading place lives in the store, not in `App` state, so scrolling redraws only the panel, and the rows are memoized apart (`Days`).

**The jump.** A loaded message is jumped to at once. Any other is asked about first (`check`): gone means a note in the panel and a fresh list. `showFromOutline` then goes the way of a search hit (`showRequest`, `until`; see [Message search](message-search.md)), but the scroll is instant, the message lands near the top, and tool runs stay as they are. `loadOlder` with `until` gathers every page it needs (`ITEMS_JUMP_MAX` items a request) and adds them in one go, so the list draws once. On a narrow screen the panel closes.

**Cost.** The whole history down to the message is drawn, so a far jump grows with the chat: about 2.6 s for 3,600 items on the machine this was built on, nearly all of it drawing. The list is not windowed.

Tests: `shared/tests/outline.test.ts`, `frontend/tests/outline.test.ts`, `chatsStore.test.ts` (jumps), `handlers.test.ts`; `npm run e2e:outline` drives a seeded chat of 1,200 messages.

# Undo send

A composer message in an open chat waits `UNDO_SEND_MS` (5 s) before it goes; an Undo pill over the box puts it back.
User page: `zumi-bot-docs/.../chatting/chats-and-composer.mdx` ("Undo send").

**Where it holds.** Only `App.sendFromComposer`'s plain `send` route (single chats, rooms, popout, island popup; all share
`chatViewProps`). Commands (`/later`, `/btw`, workflows, ...), the new-chat screen's first message, Continue, edits, resends,
queued tasks and the whiteboard's send go at once. The hold lives in the client only: the server never sees a held message.

**Pieces.**
- `state/undoSend.ts`: `createUndoSends<HeldMessage>(fire, clock)`, one held send per chat (a `useSyncExternalStore` snapshot of
  `chatId → until`). A second Send in the same chat fires the first at once, so order never changes. `flushAll` on `pagehide`
  sends what is held rather than losing it. `undoneText` puts the held text ahead of anything typed since.
  The switch is `undoSend` in `state/uiPrefs.ts`, kept on the server for every device ([App UI](ui.md)); on by default.
- `chatsStore`: `clearComposer` empties text, files, reply and (if sent) picks at Send; `undoSend` merges them back, held first.
  `beginSend`'s `boxCleared` stops the real send from wiping what was typed during the hold; failure restore still works.
- `App.tsx`: `heldSends` (one per page), `fireHeld` ref to the render's latest `sendMessage(..., boxCleared = true)`;
  `deleteChat` takes a held send back and discards its files.
- `UndoSendPill.tsx` (`undo-send.css`): countdown and a draining bar, keyed by `until` so each hold restarts it.
- `UiPrefSwitch.tsx`: the **Undo send** switch, in Settings under General and in Chrome's side panel.

**Tests.** `frontend/tests/undoSend.test.ts`; `npm run e2e:undo-send`. The e2e harness turns Undo send off in every context
(init script, which the page hands to the server) unless `start({ undoSend: true })`, so other suites' sends go at once.

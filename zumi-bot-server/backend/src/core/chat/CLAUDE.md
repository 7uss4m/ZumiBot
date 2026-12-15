# chat — docs

Before changing a file here, read the doc for its feature (repo-root paths):

- `pauseSettings.ts`, `pauseHook.ts`, `chatTmp.ts`: `docs/architecture/pause-resume.md`
- `limitResumes.ts`, `engineSwitch.ts`: `docs/architecture/usage-limit-waits.md`
- `versions.ts`, `fork.ts`, `sessionPoints.ts`: `docs/architecture/edit-resend-fork.md`
- `branchTree.ts` (and `forkedFrom` in `fork.ts`): `docs/architecture/branch-map.md`
- `picksText.ts`, and picked elements in `chatService.ts`/`groupService.ts` (`picks` dep, `rebind` on edit and resend): `docs/architecture/browser.md` (Pick paragraphs), `docs/architecture/edit-resend-fork.md`
- `roomClone.ts`, `roomSummary.ts`, `chatContinue.ts` (Continue with… on a single chat): `docs/architecture/room-clone.md`
- `taskQueue.ts`: `docs/architecture/pause-resume.md`, `docs/architecture/usage-limit-waits.md`, `docs/architecture/edit-resend-fork.md`, `docs/architecture/mid-turn-messages.md`
- `steer.ts`, and steers in `chatService.ts`/`claudeRunner.ts`/`streamParser.ts`: `docs/architecture/mid-turn-messages.md`
- `groupService.ts`: `docs/architecture/pause-resume.md`, `docs/architecture/codex.md`
- `councilService.ts`, `councilPrompts.ts` (a council room's rounds): `docs/architecture/council.md`
- `readMarks.ts`, `catchUp.ts`, `catchUpService.ts` (Catch me up at the New line): `docs/architecture/unread-and-archive.md`
- `toolImages.ts`, and a tool result's `images` in `streamParser.ts`/`chatService.ts` (`keepImages`): `docs/architecture/media-cards.md` (Captured images)
- `thinkingDisplay.ts`, and thinking in `streamParser.ts`/`chatService.ts`: `docs/architecture/thinking.md`
- `allowRules.ts` (and `shared/src/allowRules.ts`): `docs/architecture/chat-mode-and-effort.md`
- `commandResolver.ts`, `commandText.ts`, `laterSends.ts` (`/later`): `docs/architecture/agent-commands.md`
- `acknowledge.ts` (the ack line a turn opens with): `docs/architecture/ui.md`
- `replyOptions.ts`, `replyOptionsService.ts` (suggested replies after a turn): `docs/architecture/ui.md`
- `chatTitle.ts`, `chatTitleService.ts` (AI chat titles, Rename with AI): `docs/architecture/ui.md`
- `rewrite.ts`, `rewriteService.ts` (the composer's Rewrite): `docs/architecture/ui.md`
- How a run is built (the per-turn stdio bridges, the one merged `--settings` from `oneSettings`, the run's env, and the appended system prompt that must not vary): `docs/architecture/todos.md`, `docs/architecture/vault.md`, `docs/architecture/pause-resume.md`, `docs/architecture/computer-use.md`, `docs/architecture/codex.md`.
- Everything else: root `CLAUDE.md` ("Running claude" and "Single chats vs. groups"), plus the doc of the feature being changed (see "Docs by area" there).

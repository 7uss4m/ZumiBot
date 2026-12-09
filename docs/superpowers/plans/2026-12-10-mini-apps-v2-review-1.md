# Mini-Apps v2 — review round 1 fixes

Fix every item. Same hard rules as the plan (test-first, no commits/pushes/branch switches, docs updated). Each fix needs a test that fails before it.

1. **[Blocker] Codex gets write tools with no card.** `chatService.ts` adds `miniApp?.mcp` to `codexServers([...])`. Codex auto mode gives MCP calls no client review (`docs/architecture/codex.md`). Give Codex runs a read-only bridge (`miniapps_list`, `miniapps_get` only) or leave it out. Test: a Codex run gets no `miniapps_update`/`miniapps_set_data`. Update codex.md.
2. **[High] Ownership too wide.** Rule: auto-allow `set_data` only when the call comes from the same chat that pinned the app AND, in a room, from the agent that created it. Store `createdBy: {chatId, agent}` on the pinned app at pin time (fallback for old apps: chatId only, room apps not owned). Everything else gets the normal card. Tests: room member B, same agent in another chat, routine in another chat → card.
3. **[High] Wrong audit decision.** `miniAppAgentService.ts` `auditWrite` logs `approvedByUser` for auto-allowed writes. Record the real decision, or drop the duplicate record and rely on the turn's audit tap. Test it.
4. **[High] Failed `zumi.ask` not audited.** `miniAppBridge.ts`: record in `finally`/`catch` with outcome and error (timeout, stop, run error, source gone). Test each.
5. **[Medium] Plan mode.** No `set_data` auto-allow while the chat is planning (`planning()`), like process start. Test.
6. **[Medium] Orphan data files.** `MiniAppStore.setData` must check the app exists inside the store queue and return not-found; RPC and agent path both. Test removal race.
7. **[Medium] Refresh lifecycle.** Log (don't swallow) failed routine deletes in `cleanupForRemovedApp` and `setRefresh(null)`; only clear `refresh` after a successful remove or when the routine is already gone; clear a dangling `refresh` when its routine was deleted elsewhere (on list/load and on Refresh now). Tests.
8. **[Medium] Section 5 unfinished.** Move state/effects logic out of `MiniAppView.tsx` (492 lines) and trust-revoke logic out of `MiniAppDialogs.tsx` into `state/` modules with tests; components mostly render.
9. **[Medium] Flaky test.** `miniAppPermissions.test.ts` fails with `ENOTEMPTY` on temp-dir cleanup: await pending writes / use `rm({recursive, force, maxRetries})`.
10. **[Low] Read-only agents.** `agentStore.ts` `withMiniAppTools`: do not add `miniapps_update`/`miniapps_set_data` to an agent whose `tools:` list is explicitly narrow unless it already lists a write tool; add only list/get. Test.
11. **[Low] `zumi.ask` trust.** Server `miniapps:ask` must not trust a client `trusted` flag alone: re-check `app.trust.askChatIds` server-side and require a confirm token from the host dialog otherwise.

Then run `npm test`, `npm run typecheck`, `npm run lint`. Report per item: fixed how, test name, or why not.

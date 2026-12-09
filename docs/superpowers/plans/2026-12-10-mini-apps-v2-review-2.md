**Verdict: CHANGES NEEDED.** No blockers, but four things need fixing before merge, mainly the Codex gap in `zumi.ask` and refresh. All 11 review-1 items and plan sections 1–5 are in place, with tests. Typecheck and lint were not run: the permission sandbox blocked those commands.

**What I checked and found correct:**
- **Iframe network:** CSP still has `connect-src 'none'`. The bridge runs on a private MessageChannel and gestures require `isTrusted` events. The iframe has no `setData` method, and unpinned widgets get `null` from `data.get`.
- **`miniapps_update`:** it is in the CLI `permissions.ask` list and in `askEveryTime`, is kept only as allow-once, is refused as a step rule, and is refused in probes. ACP and agy engines have no bridges. Codex gets a read-only bridge that lists only list/get and refuses writes at both the bridge and the IPC.
- **`set_data` auto-allow:** only when the `createdBy` chat and agent match. `createdBy` is set on the server at pin time and the client can't supply it. It is off in Plan mode, and legacy room apps are not owned. Rename moves `createdBy.agent`.
- **`zumi.ask`:** needs a gesture. The server checks `askChatIds` itself or takes a one-time token bound to the prompt. Prompt limit 4,000 chars, answer limit 64 KiB, one ask in flight per app, 3-minute timeout. It uses the deny-all hook, writes no chat item, and is audited on success and on run failures. Trust resets on any code change.
- **Data files and refresh:** `setData` and `remove` run in the same store queue, so no orphan data file. `miniapps-data/` is in backup and `data.md`. Failed routine deletes are logged, and a dangling `refresh` is cleared on list and on Refresh now. Refresh routines target the chat, not the agent, so a rename doesn't break them. Audit records come from the turn's tap with `allowedByZumiBot: 'miniapps'`.
- **Tests:** the 17 mini-app test files pass (163 tests). `node_modules/@zumibot` links to this worktree.

## Medium

**M1. `zumi.ask` on a Codex source chat can run without the deny-all hook.** `backend/src/core/btw/sideQuestions.ts:1026` onward (`ephemeralAsk`) only refuses Codex inside rooms. A single Codex chat goes through `startSideRun`, and `sideRun.ts:361` lets a Codex side answer run without the deny hook when the hook is not confirmed.
- **Failure:** a pinned app with `askChatIds` trust sends `zumi.ask("run rm …")` with no dialog. Codex auto mode gives tools no client review. This breaks the rule "no tools in zumi.ask", and the prompt is untrusted iframe text.
- **Fix:** in `ephemeralAsk`, refuse when `engine === 'codex'` (or fail hard whenever the hook is not confirmed on an ephemeral ask). Add a test.

**M2. Refresh can be turned on for a Codex agent, then every run fails silently.** `backend/src/core/miniapps/miniAppRefresh.ts:50-55` checks for archived, asked-chat and room sources, but not the engine. A quiet routine runs as a probe, and `sideQuestions.ts` (`if (base.codex) return fail(PROBE_CODEX_REFUSAL)`) refuses probes on Codex.
- **Failure:** the user picks "every 15 min" on a Codex chat's app. The routine is saved, and every run is refused forever.
- **Fix:** look up the engine in `setRefresh` and refuse with a clear error when probes are not supported. Also hide the option in `canConfigureRefresh`. Add a test.

## Low

**L1. Some failed asks are not audited.** `miniAppBridge.ts:319` ("User confirmation is required") and `:339` ("already in flight") throw without calling `auditAsk`. These are the refusals most likely to come from a misbehaving app. **Fix:** call `auditAsk('error', …)` before both throws.

**L2. In a room, `zumi.ask` answers as `members[0]`, not the agent that created the app.** See `sideQuestions.ts:1026` and the `fallbackAgent` at `miniAppBridge.ts:327`. **Failure:** a room app made by agent B gets its answer from agent A. **Fix:** pass `app.createdBy?.agent` through `sideAsk` and use it when it is still a room member.

**L3. A failed routine delete on app removal leaves a routine still running.** `miniapps:remove` (`miniAppsHandlers.ts:147-152`) removes the app first, then calls `cleanupForRemovedApp` (`miniAppRefresh.ts:106`), which only logs on failure. **Failure:** the routine keeps firing paid probes, and each `set_data` returns "Mini-app not found". **Fix:** delete the routine first and fail the remove if that fails, or keep a retry, or disable the routine in a list sweep.

**L4. Cleaning up a dangling refresh during list has side effects.** `miniAppRefresh.ts:100` calls `apps.update`, which bumps `updatedAt` and so reorders the sidebar (`sortMiniApps`). It also doesn't broadcast `miniapps:changed`, so other open tabs keep showing the stale refresh label. **Fix:** clear `refresh` without touching `updatedAt`, and broadcast once if anything was cleaned.

**L5. The ask confirm token is minted on the client's request with no proof the dialog was shown.** `miniapps:confirmAsk` (`miniAppBridge.ts` `confirmAsk`) gives a token to any RPC caller, so it adds little over the old `trusted` flag. The real gate is that the iframe can't reach RPC. Acceptable, but `mini-apps.md` should say the token binds the prompt and is defense-in-depth only.

**L6. Section 5 is only partly done.** Components still hold some effects: `MiniAppFrame.tsx` has 10 hook/api uses (375 lines) and `MiniAppView.tsx` has 5 (410 lines). Most logic did move into tested `state/` modules. This is an observation, not a blocker.

**Not verified:** `npm run typecheck`, `npm run lint`, and the full `npm test`. Please run them before merge.

CHANGES NEEDED

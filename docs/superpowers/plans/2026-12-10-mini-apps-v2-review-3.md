I checked every review-2 item and all six are fixed. M1, M2 and L1–L4 each have a test, and L5 was a docs-only change, now made. I found no regressions. `npm run typecheck` and `npm run lint` both pass with no errors. I also ran the mini-app tests plus every test file the fixes touched: 39 files, 974 tests, all passing.

## Review-2 items

| Item | Fix | Test |
|---|---|---|
| **M1** `zumi.ask` on a Codex chat | `ephemeralAsk` now refuses when the agent's engine or the chat's engine is Codex, and checks the base Codex flag again after that (`sideQuestions.ts:76-84`). Rooms still go through `refuseCodex`. Claude side runs keep `SIDE_GUARD_SETTINGS`, and every tool request is denied (`sideRun.ts:314`). | `miniAppAsk.test.ts:104`: a Codex chat and a chat continued on Codex are both refused, and the Codex runner is never called. |
| **M2** Refresh on Codex | `setRefresh` refuses unless the chat runs on Claude, so ACP and agy chats are refused too (`miniAppRefresh.ts:58-61`). `engineOf` is wired in. `canConfigureRefresh` hides the option. | `miniAppRefresh.test.ts:195` and `frontend/tests/miniAppView.test.ts:64-69` |
| **L1** Unaudited refusals | `auditAsk('error', …)` now runs before the "confirmation required" error and the "already in flight" error (`miniAppBridge.ts:333`, `:357`). | `miniAppBridge.test.ts:485`, `:500` |
| **L2** Room answers from `members[0]` | `createdBy.agent` is passed to `sideAsk`. It is used while that agent is still in the room, and `members[0]` is the fallback. | `miniAppAsk.test.ts:157`, plus the room test in `miniAppBridge.test.ts` |
| **L3** Routine left running after remove | `miniapps:remove` deletes the routine first and fails if that delete fails. The app stays and no change broadcast goes out. | `miniAppsHandlers.test.ts:220-228` and `miniAppRefresh.test.ts:149` |
| **L4** List cleanup side effects | New `clearRefresh` keeps `updatedAt` unchanged. `reconcileList` and `refreshNow` broadcast once, and a list with nothing to clean doesn't broadcast. The test clock moves forward on every call, so a bumped `updatedAt` would fail the test. | `miniAppRefresh.test.ts:156-182` |
| **L5** Confirm token | `mini-apps.md:29` now says the iframe having no RPC access is the real boundary. The token binds the exact prompt and is defense-in-depth only. | docs only |

## Security focus, re-checked against the new code
- **Iframe network, `miniapps_update`, Codex read-only bridge:** none of the fixes touched these, so the earlier verdict still holds.
- **`set_data` ownership:** `createdBy` is still set by the server at pin time from the chat or the message's author agent. A client value is replaced whenever the server can work out the creator. The probe path passes the owned apps only when `probeMiniApps` exists.
- **`zumi.ask`:** no tools on any engine (Codex is refused). It needs server-side trust or a one-time token bound to the prompt. The prompt, answer, in-flight and timeout limits are unchanged. Every refusal is now audited.
- **Orphans:** data-file writes and removal run in the same store queue. Routine deletes now fail loudly. `RoutineStore.get` returns null only when the routines file is missing or corrupt, so the list cleanup won't unbind a routine because of a read error.

## Findings

**Blocker / High / Medium:** none.

**Low:**

1. **Refresh can break if the agent is later switched to Codex.** `zumi-bot-server/backend/src/core/miniapps/miniAppRefresh.ts:58`
   - The engine is checked only when refresh is turned on.
   - **Failure:** the user turns on refresh, then edits that agent's provider to Codex. From then on, every quiet probe is refused with `PROBE_CODEX_REFUSAL`. The app still shows "every 15 min", but the data never updates. ("Continue on Codex" doesn't cause this: it makes a new chat, so the app's source chat doesn't change.)
   - **Fix:** in `reconcileList`, clear or flag `refresh` when the source agent's engine is no longer Claude. Or have the refresh routine run turn the schedule off on that refusal.

2. **One review-2 observation still stands (not a defect).** L6: `MiniAppFrame.tsx` and `MiniAppView.tsx` still hold some effects, as noted last round.

Not run: the full `npm test` and `npm run e2e`.

CLEAN

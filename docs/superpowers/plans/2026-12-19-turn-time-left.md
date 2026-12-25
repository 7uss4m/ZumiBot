# Turn Time-Left Hint Implementation Plan

> **For agentic workers:** Each task is implemented by Codex (gpt-6.1-sol, medium) and reviewed in the main Claude session (Opus, medium). Steps use checkbox (`- [ ]`) syntax for tracking. Do NOT commit: the user commits.

**Goal:** Show a muted "~N min left" on running turns (single chats and group rooms), guessed from the same agent's past turns with similar prompt length and tools.

**Architecture:** A `TurnTimes` service in `backend/src/core/usage/` (beside `TurnCosts`) records finished turns to `turn-times.jsonl`, estimates at turn start and on each new tool via a pure function in `shared/src/turnEta.ts`, and broadcasts `chats:turnEta`. `ChatService`'s turn path (used by group `agentTurn` too) feeds it next to `costCall('start'|'end')`. The client keeps a map by `turnKey` (pattern of `useTurnCosts`) and a pure formatter renders the text.

**Tech Stack:** TypeScript, Node, React 19, vitest.

**Spec:** `docs/superpowers/specs/2026-12-19-turn-time-left-design.md`

## Global Constraints

- Minimum history: fewer than 5 candidate turns for the agent → no estimate (null), no text.
- Keep last 200 records per agent.
- Record only turns that ended `ok && !stopped`; never Compact runs.
- Agent key = `spec.author ?? spec.agentName` (same as `costAgent`).
- Copy: `<1 min left`, `~N min left` (N = ceil minutes), `~N h left` (N = ceil hours, from 60 min up), `longer than usual` (elapsed ≥ expected).
- Every service call from the turn path is wrapped in try/catch and logged, never failing a turn (as `costCall`).
- Pure logic lives in `shared/src` and `frontend/src/state` (frontend tests only cover `state/` and `net/`).
- Root `CLAUDE.md` stays ≤ 16 KB. Comments short, say why. No new dependencies.

## Review Focus

- Agent renamed while history exists → estimates continue under the new name (rename moves lines in `turn-times.jsonl`).
- Corrupt or partial line in `turn-times.jsonl` (crash mid-append) → skipped, other lines load.
- Tab reconnects mid-turn → `chats:turnEtas` gives the running turn's estimate; ended turns not shown.
- Two members of one group running at once → each block shows its own hint (keyed by `turnKey(chatId, agent)`).
- Turn stopped by user or failed → not recorded; client entry ends (hint disappears).

---

### Task 1: Pure estimate and formatter

**Files:**
- Create: `zumi-bot-server/shared/src/turnEta.ts`
- Create: `zumi-bot-server/frontend/src/state/turnEta.ts`
- Test: `zumi-bot-server/shared/tests/turnEta.test.ts` (match where shared tests live; if none, `backend/tests/core/turnEta.test.ts`)
- Test: `zumi-bot-server/frontend/tests/state/turnEta.test.ts`

**Interfaces:**
- Produces (shared):
  ```ts
  export interface TurnTimeRecord { agent: string; at: number; ms: number; chars: number; attach: boolean; tools: string[] }
  export interface TurnEta { chatId: string; agent: string; startedAt: number; expectedMs: number | null; endedAt?: number }
  export const TURN_ETA_MIN_SAMPLES = 5
  export const TURN_TIMES_KEEP = 200
  export function estimateTurnMs(past: readonly TurnTimeRecord[], now: { chars: number; attach: boolean; tools: readonly string[] }): number | null
  ```
- Produces (frontend): `export function formatTimeLeft(expectedMs: number | null, elapsedMs: number): string | null`

- [ ] **Step 1: Write failing tests**

`estimateTurnMs`:
- `returns null with fewer than 5 records` (4 records → null).
- `median of same-size bucket` (bucket = `Math.floor(Math.log2(chars + 1))`): 5 records chars≈100 with ms [10,20,30,40,50]s plus 5 records chars≈10000 with ms 600s; prompt chars 120 → 30_000.
- `widens to neighbour buckets when bucket has < 5` : 3 in own bucket, 3 in adjacent → median of those 6.
- `falls back to all agent records when widened still < 5` (≥5 total) → median of all.
- `prefers records containing all seen tools`: 6 length-matched records, 5 of which include `Bash` with ms 100s, 1 without at 5s; tools `['Bash']` → 100_000. With tools `['Nope']` (no match ≥5) → length-match median.
- `attach mismatch is ignored when it leaves < 5`, used as a filter when ≥5 remain.
- Median of even count = mean of middle two.

`formatTimeLeft`:
- `(null, 0)` → `null`; `(120_000, 0)` → `~2 min left`; `(120_000, 61_000)` (59 s left) → `<1 min left`; `(150_000, 0)` → `~3 min left`; `(3_600_000 * 2, 0)` → `~2 h left`; `(3_700_000, 0)` → `~2 h left`; `(60_000, 60_000)` → `longer than usual`; `(60_000, 90_000)` → `longer than usual`.

- [ ] **Step 2: Run, verify fail** — `npx vitest run <both test files>` → FAIL (module not found).
- [ ] **Step 3: Implement both modules.** Order of filters: length bucket (widen ±1, then all), then attach filter if ≥5 survive, then tools filter (record.tools ⊇ seen) if ≥5 survive. Median of `ms`.
- [ ] **Step 4: Run, verify pass.**

### Task 2: TurnTimes service, store, wiring, RPC

**Files:**
- Create: `zumi-bot-server/backend/src/core/usage/turnTimesStore.ts`
- Create: `zumi-bot-server/backend/src/core/usage/turnTimes.ts`
- Modify: `zumi-bot-server/backend/src/wiring/usage.ts` (construct, broadcast `chats:turnEta`, return `turnTimes`)
- Modify: `zumi-bot-server/backend/src/app.ts` (pass `turnTimes` wherever `turnCosts` goes: ChatService dep, rpc deps, processes `forget`)
- Modify: `zumi-bot-server/shared/src/types.ts` (`ZumiBotApi.chats.turnEtas(): Promise<TurnEta[]>`, `onTurnEta(cb): () => void`, beside `turnCosts`)
- Modify: `zumi-bot-server/backend/src/rpc/handlers/chatsHandlers.ts`, `rpc/handlers/deps.ts` (`'chats:turnEtas': () => d.turnTimes.list()`)
- Modify: `zumi-bot-server/backend/src/rpc/embedGuard.ts` and any other list naming `turnCosts` (grep `turnCost` across backend/src and frontend/src; mirror each)
- Modify: agent rename path (`agentsSync.ts` / `agents:save` rename steps): call `turnTimes.renameAgent(from, to)`, caught and logged, after the synchronous approval move
- Test: `zumi-bot-server/backend/tests/core/usage/turnTimes.test.ts`, `turnTimesStore.test.ts`

**Interfaces:**
- Consumes: Task 1 `TurnTimeRecord`, `TurnEta`, `estimateTurnMs`, `TURN_TIMES_KEEP`.
- Produces:
  ```ts
  // turnTimesStore.ts
  export class TurnTimesStore {
    constructor(file: string)
    load(): Promise<TurnTimeRecord[]>          // skips unparsable lines; keeps last TURN_TIMES_KEEP per agent
    append(r: TurnTimeRecord): Promise<void>   // compacts (rewrites atomically, tmp+rename) when lines exceed keep*agents*1.5 or similar
    renameAgent(from: string, to: string): Promise<void>
  }
  // turnTimes.ts
  export interface TurnTimesDeps { store: Pick<TurnTimesStore,'load'|'append'|'renameAgent'>; emit(e: TurnEta): void; now(): number }
  export class TurnTimes {
    start(chatId: string, agent: string, f: { chars: number; attach: boolean }): void
    tool(chatId: string, agent: string, name: string): void   // re-estimate + emit only when name is new to this turn
    end(chatId: string, agent: string, r: { ok: boolean; stopped: boolean }): void // records when ok && !stopped, emits with endedAt, then drops entry
    list(): TurnEta[]           // running turns only
    forget(chatId: string): void
    renameAgent(from: string, to: string): Promise<void>
  }
  ```
  History loads lazily once (first `start` awaits nothing: before load completes, estimate is null and is re-emitted when load resolves if the turn still runs).

- [ ] **Step 1: Write failing tests**: store skips a broken last line; store caps to 200 per agent on load; rename moves only that agent's lines; service `start` with 5 matching records emits `expectedMs` = median; `tool` with new name re-emits, same name twice emits once; `end({ok:true,stopped:false})` appends a record with `ms = now - startedAt`, sorted distinct tools, then `list()` is empty; `end` with `stopped:true` or `ok:false` appends nothing but still emits `endedAt`; `forget` drops a chat's entries without emit; store `append` throwing is caught (no throw from `end`).
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement store, service, wiring, RPC, API types, rename hook.** Data file path: `join(dataDir, 'turn-times.jsonl')`, same way `usage-records.jsonl` path is built.
- [ ] **Step 4: Run tests + `npm run typecheck` → pass.**

### Task 3: Feed TurnTimes from ChatService's turn path

**Files:**
- Modify: `zumi-bot-server/backend/src/core/chat/chatService.ts` (dep `turnTimes?: Pick<TurnTimes,'start'|'tool'|'end'>` beside `turnCost` ~line 455; calls beside `costCall('start')` ~5365, tool items in `add` ~3194, `costCall('end')` ~5757)
- Test: `zumi-bot-server/backend/tests/core/chatService.test.ts` (or a new focused file using the same fake CLI fixtures)

**Interfaces:**
- Consumes: Task 2 `TurnTimes` methods.

- [ ] **Step 1: Write failing tests** with a fake `turnTimes` recorder: a normal single-chat turn calls `start(chatId, agent, {chars: <prompt text length>, attach: false})`, `tool` once per tool item name, `end(..., {ok:true, stopped:false})`; a stopped turn ends with `stopped:true`; a Compact run calls nothing; a group member turn (spec.author set) uses the member name; a throwing `turnTimes.start` does not fail the turn.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement.** Wrap like `costCall` (a `timeCall` helper, skipped when `spec.compact`). `chars` = the user prompt's text length as sent (text parts only), `attach` = prompt has image/file parts. `ok`/`stopped` = the turn's final values computed in the `finally` — move or duplicate so `end` sees the final values (end must run in the finally even on throw, with `ok:false`).
- [ ] **Step 4: Run tests + typecheck → pass.**

### Task 4: Client hook, UI, docs

**Files:**
- Modify: `zumi-bot-server/frontend/src/net/api.ts` (`turnEtas`, `onTurnEta`)
- Create: `zumi-bot-server/frontend/src/net/useTurnEtas.ts` (copy `useTurnCosts` pattern; on a push with `endedAt`, delete the key)
- Create (if logic needed): `zumi-bot-server/frontend/src/state/turnEtaMap.ts` with `applyTurnEta(prev: ReadonlyMap<string, TurnEta>, e: TurnEta): ReadonlyMap<string, TurnEta>` + test in `frontend/tests/state/`
- Modify: `zumi-bot-server/frontend/src/App.tsx` (hook on while connected; pass map to `MessageList`)
- Modify: `zumi-bot-server/frontend/src/components/MessageList.tsx`: muted `<span className="time-left" data-testid="time-left">` after the Working/Thinking text (~line 602), in the tail's running ToolRun "Thinking…" row (pass text down to `ToolRun.tsx`), and in each active member's live block (`renderLive`) keyed by `turnKey(chat.id, agent)`. Not while compacting.
- A shared ticking hook (e.g. `useNow(intervalMs, active)`) re-rendering every 15 s only while a shown turn has `expectedMs !== null`.
- CSS beside `.live-thought` styling: muted, small, margin-left.
- Docs: create `docs/architecture/turn-eta.md`; add index line in root `CLAUDE.md` "Docs by area" (`[Time-left hint](docs/architecture/turn-eta.md): turnTimes*.ts, turnEta.ts, useTurnEtas.ts`); add `turn-times.jsonl` to `docs/architecture/data.md`; add a user docs mention in the relevant `zumi-bot-docs` chat page; add a CHANGELOG draft line (check how the draft section is named at top of `CHANGELOG.md`).

- [ ] **Step 1: Write failing test** for `applyTurnEta`: push without `endedAt` sets key; push with `endedAt` deletes key; other keys untouched.
- [ ] **Step 2: Run, verify fail.**
- [ ] **Step 3: Implement hook, UI, CSS, docs.**
- [ ] **Step 4: Verify:** `npm test`, `npm run typecheck`, `npm run lint` → all pass. `npm run build:server` succeeds.

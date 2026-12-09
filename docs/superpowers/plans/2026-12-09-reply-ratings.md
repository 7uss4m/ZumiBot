# Plan: thumbs up / thumbs down on assistant replies, fed into Agent Coach

Repo root: `/home/mhdaljuboori/Developments/AI/ZumiBot/.claude/worktrees/reply-ratings-coach-cf6399`. All paths below are relative to it, and all commands run from it.

Read these before coding: `CLAUDE.md`, `docs/architecture/agent-coach.md`, `docs/architecture/data.md`, `docs/architecture/wiring.md`, `docs/architecture/deploy-and-sync.md`.

Repo rules that apply to every step:
- Comments are short and say *why*.
- Never use a `title=` attribute in TSX. Use `data-tip` instead; `frontend/tests/noTitleAttribute.test.ts` fails on `title=`.
- Mark floating promises with `void`. `npm run lint` enforces promise safety.
- Logs never contain chat text, notes or paths. Log only an error `code`.
- Keep logic out of components. Frontend tests only cover `src/state/` and `src/net/`.

---

## 0. Design decisions (each with its reason)

### D1. Ratings live in their own file, `ratings.json`, not on the chat item or `ChatMeta`
Store `<dataDir>/ratings.json` (0600, written with `writeFileAtomic`), with one record per `(chatId, itemId)`.

Why:
- **Proving Ground.** A future eval area needs a per-agent query across every chat ("every 👎 for agent X"). On chat items, that would mean loading every `chats/<id>.json`. On `ChatMeta`, it would mean scanning `chats.json`, which the client loads in full for the sidebar, so notes would bloat it.
- **Self-contained record.** The record stores an excerpt of the reply and of the user prompt it answered. It stays a usable eval case after Edit, Resend or regenerate hides the item, and after the chat is deleted.
- **Sync.** A dedicated file joins by key with later-`updatedAt`-wins and tombstones, like `coach.json` and `workflow-messages.json`. `chats.json` metas merge whole-meta newest-wins, which would lose a rating made on the other machine.
- **Edit, Resend, Fork.** Item ids are stable across versions. A hidden version keeps its rating and shows it again when switched back. Fork and room clone do **not** copy ratings: one rating is one judgment, and copying would double-count it in Proving Ground.
- **Deleted chat.** The ratings are **kept**. They are the user's explicit feedback and an eval case, and they hold their own excerpts. Coach does the same: its proposals keep the quote after the chat is gone.
  - If the owner prefers dropping them, add `RatingStore.dropChat(chatId)` and call it from the `chats:delete` handler. This is not part of this plan.
- **Agent rename.** The ratings move with the agent (`RatingStore.renameAgent`), from both rename paths: `agents:save` in `agentsHandlers.ts` and `renameAgent` in `wiring/agents.ts`. The move bumps `updatedAt` so it wins the sync.
- **Agent delete.** Ratings are **kept**, like usage records. They are history for Proving Ground.
  - Because of that, the store does NOT join the agents sync's `remembered()`. That list exists to forget data of deleted agents, and every name in it gets `removed()` calls.

### D2. How ratings feed Agent Coach (minimal and consistent with today's rules)
- **A rating with a note (👎 or 👍)** becomes a correction whose `message` is the note. It skips `correctionGate`: an explicit rating is a stronger signal than the gate's guess.
  - Quote validation is unchanged: `said` is built from `message`, so the quote must be a substring of the note.
  - A 👍 note tells the model what to keep doing.
- **A 👎 without a note** cannot be quoted on its own, so by itself it never triggers a call. It is still used in two ways:
  - (a) In the normal item loop, a typed user message whose preceding reply has a live 👎 skips the gate.
  - (b) A *fresh* bare 👎 (newer than the rating marker) adds the first message the user typed after that reply, even when that message was before the item marker. This covers the case "I already wrote the message, then rated it later".
  - A bare 👎 with no later typed message adds nothing to Coach. It is still stored for Proving Ground.
- **Triggering a sweep.** Ratings do not change `ChatMeta.updatedAt` (that would reorder the sidebar). The coach marker gains `ratedAt`:
  - `ChatMeta.coach = {after, at, ratedAt?}`, where `ratedAt` is the latest rating `updatedAt` the coach has read for this chat.
  - A chat also qualifies when it has a *settled* rating newer than `ratedAt`. Settled means its `updatedAt` is at least `COACH_QUIET_MS` (15 min) old, so the user can finish editing the note.
  - All other qualify rules still apply: skipped kinds, `inFlight`, pause, running, the chat quiet for 15 min, a coached agent, and `since`.
- **`coach` switch and `since`.** A rating counts only when its `agent` is coached and in the chat, and `rating.updatedAt > since[agent]`.
- **Clearing.** Clearing a rating writes a tombstone and bumps `updatedAt`. That triggers at most one cheap check (items load, no model call when nothing qualifies), and the marker then moves.

### D3. API
Two methods and one event:
- `ratings:list(chatId)` returns the chat's live ratings, `ChatRating[]`.
- `ratings:set(chatId, itemId, rating: 'up' | 'down' | null, note: string | null)` is a full-state set. It returns `ChatRating | null`.
- Event `ratings:changed {chatId}`. It carries no text; the tab refetches that chat.

### D4. UI
- Two thumb buttons in the agent-message hover toolbar, right after Copy.
- Clicking a thumb that is not active sets it at once (with no note) and opens a small note popover. Clicking the active thumb clears the rating.
- A chip under the message shows the current rating and the start of its note. Clicking the chip reopens the popover to edit the note or remove the rating.
- Hidden in these places:
  - read-only chats
  - the island popup (`compact`)
  - live items (`item.turn` set)
  - items with empty text
- Pure logic lives in `frontend/src/state/ratings.ts`.

---

## 1. Shared: `zumi-bot-server/shared/src/ratings.ts` (new)

```ts
export const RATINGS = ['up', 'down'] as const
export type Rating = (typeof RATINGS)[number]
export const RATING_NOTE_MAX = 500          // characters (code points), after trim
export const RATING_REPLY_MAX = 4000        // stored reply excerpt, head
export const RATING_PROMPT_MAX = 2000       // stored prompt excerpt, head
export const RATINGS_KEPT = 5000            // live records kept, newest updatedAt first
export const RATING_TOMBSTONE_MS = 90 * 86_400_000

/** One rating of one assistant reply item; Proving Ground reads these later. */
export interface ReplyRating {
  chatId: string
  itemId: string
  agent: string            // file name of the agent that wrote the reply
  rating: Rating | null    // null = cleared: a tombstone, so sync does not bring it back
  note?: string            // trimmed, non-empty; absent = none
  reply: string            // the reply text when rated, cut at RATING_REPLY_MAX; '' on a tombstone
  prompt?: string          // the nearest earlier user message, cut at RATING_PROMPT_MAX; absent on a tombstone or when none
  createdAt: number
  updatedAt: number        // bumped by every change: sync's per-record winner
}
export interface RatingsFile { v: 1; ratings: ReplyRating[] }
/** What a tab sees: no excerpts. */
export interface ChatRating { itemId: string; agent: string; rating: Rating; note: string | null; updatedAt: number }

export const emptyRatingsFile = (): RatingsFile => ({ v: 1, ratings: [] })
export const ratingKey = (chatId: string, itemId: string): string => `${chatId}\n${itemId}`
export const isRating = (v: unknown): v is Rating => v === 'up' || v === 'down'
/** Head of `text` by code points, with '…' when cut. */
export function cutChars(text: string, max: number): string
/** null when fine, else 'A note is at most 500 characters.' (checked on the trimmed text, counted in code points). */
export function noteProblem(note: string): string | null
export function chatRatingOf(r: ReplyRating): ChatRating | null   // null for a tombstone
/** Drops tombstones whose updatedAt is older than RATING_TOMBSTONE_MS; keeps the newest RATINGS_KEPT live records (by updatedAt); keeps file order. */
export function pruneRatings(f: RatingsFile, now: number): RatingsFile
```

**Test** — new `zumi-bot-server/shared/tests/ratings.test.ts`:
- `cutChars` counts an emoji as one character and appends `…` only when it cuts.
- `noteProblem`:
  - 500 characters is fine.
  - 501 is refused.
  - Whitespace around the note is ignored.
- `chatRatingOf`:
  - returns null for a tombstone
  - maps `note` absent to `null`
- `pruneRatings`:
  - an old tombstone is dropped
  - a recent tombstone is kept
  - with more than `RATINGS_KEPT` live records, the oldest go
  - tombstones do not count toward the cap

Also edit `zumi-bot-server/shared/src/types.ts`:
- `ChatMeta.coach` becomes `coach?: { after: string; at: number; ratedAt?: number }`. Update the trailing comment: `ratedAt` is the latest rating updatedAt read (ratings.md).
- In `ZumiBotApi`, after the `coach` block, add:
  ```ts
  ratings: {
    list(chatId: string): Promise<import('./ratings').ChatRating[]> // the chat's live ratings; [] for an unknown chat
    set(chatId: string, itemId: string, rating: import('./ratings').Rating | null, note: string | null): Promise<import('./ratings').ChatRating | null> // full state: a null note removes it; null rating clears
    onChanged(cb: (chatId: string) => void): () => void // `ratings:changed` carries only the chat id
  }
  ```
- In `zumi-bot-server/shared/src/rpc.ts`, add to the `RpcEvent` union: `| { event: 'ratings:changed'; payload: { chatId: string } } // no text: the tab refetches that chat`.

---

## 2. Backend store: `zumi-bot-server/backend/src/core/ratings/ratingStore.ts` (new)

Copy the structure of `core/coach/coachStore.ts`: a promise queue `tail`, `load()`, the move-aside on bad JSON, and a rethrow for other read errors.

```ts
export class RatingStore {
  constructor(private readonly path: string, private readonly now: () => number = Date.now)
  read(): Promise<RatingsFile>                                    // structuredClone
  mutate(fn: (f: RatingsFile) => RatingsFile | null): Promise<RatingsFile>  // prunes with pruneRatings, writeFileAtomic(path, JSON, 0o600)
  /** Moves every record of `from` to `to`, bumping updatedAt (sync winner). No write when none. */
  renameAgent(from: string, to: string): Promise<void>
}
```

Parsing rules:
- An entry is kept only when:
  - `chatId`, `itemId`, `agent` and `reply` are strings, and `chatId` and `itemId` are non-empty
  - `rating` is `'up'`, `'down'` or `null`
  - `createdAt` and `updatedAt` are finite numbers
  - `note` and `prompt` are absent or strings
- Any other entry is dropped.
- Not an object, or `ratings` not an array: move the file to `ratings.json.bad-<ms>` (chmod 0600) and log `ratings.json is not valid: moved aside`.
- ENOENT reads as empty.
- Any other read error is rethrown, with the in-memory copy unchanged.
- When there are duplicate keys, keep the one with the later `updatedAt`.

Add the folder pointer `zumi-bot-server/backend/src/core/ratings/CLAUDE.md`:
```
# ratings — docs

Before changing code here, read `docs/architecture/ratings.md` (repo-root path).
```

**Test** — new `zumi-bot-server/backend/tests/core/ratingStore.test.ts`. Use a temp dir and mirror `coachStore.test.ts`:
- missing file → empty
- a mutate writes mode 0600 and a re-read returns the same data
- bad JSON is moved aside, and the store starts empty
- a junk entry is dropped and the good ones are kept
- `renameAgent` moves only `from`, bumps `updatedAt`, and writes nothing when there is no match
- the prune runs on write: an old tombstone is gone

## 3. Backend service: `zumi-bot-server/backend/src/core/ratings/ratingService.ts` (new)

```ts
export interface RatingServiceDeps {
  store: Pick<RatingStore, 'read' | 'mutate'>
  chats: Pick<ChatStore, 'get' | 'loadItems'>
  changed(chatId: string): void
  now(): number
}
export class RatingError extends Error {}   // its message reaches the client as is
export class RatingService {
  list(chatId: string): Promise<ChatRating[]>   // live records of the chat, oldest updatedAt first
  set(chatId: string, itemId: string, rating: Rating | null, note: string | null): Promise<ChatRating | null>
}
```

`set` behavior:
1. `meta = chats.get(chatId)`. If it is null, throw `RatingError('That chat is gone.')`. If `meta.asked` is set, throw `RatingError('This chat cannot be rated.')`.
2. When `rating === null`:
   - mutate: if there is no live record for the key, return `null` (no write).
   - Otherwise replace it with a tombstone: `{chatId, itemId, agent, rating: null, reply: '', createdAt, updatedAt: now}` (no note, no prompt).
   - Call `changed(chatId)` only if something was written. Return `null`.
   - The item does not need to exist, so a hidden reply can still be cleared.
3. Otherwise:
   - `items = await chats.loadItems(chatId)`; `idx = items.findIndex(i => i.id === itemId)`.
   - Refuse with `'That reply is gone.'` when:
     - the item is not found,
     - its type is not `'assistant'`, or
     - its text is blank.
   - Refuse with `'Wait for the reply to finish.'` when `item.turn !== undefined`.
   - `agent = item.agent ?? meta.agentName`. If it is `''`, refuse with `'That reply is gone.'`.
   - `prompt` is the text of the nearest `type === 'user'` item before `idx`, cut to `RATING_PROMPT_MAX`. Leave it absent when there is none.
   - `noteText = note?.trim() || undefined`.
   - Mutate:
     - When a live record exists with the same `rating` and the same `note`, write nothing and return its view without calling `changed`.
     - Otherwise write `{chatId, itemId, agent, rating, ...(noteText ? {note: noteText} : {}), reply: cutChars(item.text, RATING_REPLY_MAX), ...(prompt ? {prompt} : {}), createdAt: existingLive?.createdAt ?? now, updatedAt: now}`.
   - Call `changed(chatId)` and return `chatRatingOf(record)`.
4. Any non-`RatingError` from the store is logged as `console.error('saving a rating failed:', code ?? 'error')` and rethrown as `new RatingError('Could not save the rating.')`, because an fs error names a path.

**Test** — new `zumi-bot-server/backend/tests/core/ratingService.test.ts`. Use a real `RatingStore` in a temp dir and a fake `chats`:
- **Rating a reply:**
  - `agent` comes from `item.agent`, and falls back to `meta.agentName`.
  - `prompt` is the nearest earlier user message.
  - `reply` is cut at 4000 characters.
  - `changed` is called with the chatId.
- **Re-rating:**
  - The same rating and note again: no write, no `changed`.
  - Switching up to down keeps `createdAt` and bumps `updatedAt`.
  - A note `'  '` is stored as absent.
- **Clearing:**
  - Clearing makes a tombstone with `reply: ''` and no note or prompt, and `list` no longer returns it.
  - Clearing a record that does not exist returns `null`, with no write and no `changed`.
- **Refusals:**
  - missing chat
  - missing item
  - a user item
  - a blank assistant item
  - a live item (`turn: 't1'`)
  - an asked chat
- `list` returns only live records of that chat.

## 4. RPC handlers: `zumi-bot-server/backend/src/rpc/handlers/ratingsHandlers.ts` (new)

```ts
export type RatingsHandlerDeps = Pick<HandlerDeps, 'ratings'>
export function createRatingsHandlers(d: RatingsHandlerDeps): AreaHandlers {
  return {
    'ratings:list': (chatId) => d.ratings.list(str(chatId, 'chatId')),
    'ratings:set': (chatId, itemId, rating, note) =>
      d.ratings.set(str(chatId, 'chatId'), replyId(itemId), ratingArg(rating), noteArg(note))
  }
}
```

Argument checks:
- `replyId`: `strMax(v, 'itemId', 200)`, and non-empty; otherwise throw `TypeError('itemId must be 1 to 200 characters')`.
- `ratingArg`: `null` (or `undefined`) maps to `null`. Otherwise the value must satisfy `isRating`, else throw `TypeError("rating must be 'up', 'down' or null")`.
- `noteArg`: `null`/`undefined` maps to `null`. Otherwise:
  - `strMax(v, 'note', RATING_NOTE_MAX * 4)` as the raw bound;
  - then, if `noteProblem(v) !== null`, throw `TypeError(\`note must be at most ${RATING_NOTE_MAX} characters\`)`.

Wire it up:
- `rpc/handlers.ts`: import it and add `createRatingsHandlers(d)` in alphabetical position, after `createProcessesHandlers`/`createRecordingsHandlers`.
- `rpc/handlers/deps.ts`: add the dep below, after `coachChanged`:
  ```ts
  /** Reply ratings (docs/architecture/ratings.md); `renameAgent` moves an agent's ratings with it. */
  ratings: Pick<RatingService, 'list' | 'set'> & { renameAgent(from: string, to: string): Promise<void> }
  ```
- `rpc/handlers/agentsHandlers.ts` (`agents:save` rename block): right after the coach rename, add:
  ```ts
  // Reply ratings follow the agent; caught like voice.
  await d.ratings.renameAgent(result.renamedFrom, result.name)
    .catch((err) => console.error('renaming reply ratings failed:', err instanceof Error ? err.message : 'unknown error'))
  ```

**Tests:**
- `backend/tests/rpc/handlerKeys.test.ts`: add `'ratings:list'` and `'ratings:set'` to `KEYS` in sorted position.
- New `backend/tests/rpc/ratingsHandlers.test.ts`, in the style of `remindersHandlers.test.ts`:
  - `rating: 'meh'` rejects.
  - A 501-character note rejects.
  - A number as the note rejects.
  - An empty itemId rejects.
  - `null` rating with `undefined` note calls `set(c, i, null, null)`.
  - A valid call passes the arguments through unchanged.
- `backend/tests/rpc/handlers.test.ts`:
  - add a `ratings` stub to the deps object (`list`, `set`, `renameAgent` pushing to a calls array);
  - in the existing `agents:save` rename test, assert `['renameAgent', from, to]` was recorded.

## 5. Wiring: `zumi-bot-server/backend/src/wiring/ratings.ts` (new)

```ts
export function wireRatings(ctx: Pick<WiringContext, 'dataDir' | 'broadcast'>, needs: { chats: ChatStore }) {
  const ratingStore = new RatingStore(join(ctx.dataDir, 'ratings.json'))
  // Only the chat id: a note never rides an event.
  const ratingsChanged = (chatId: string): void => ctx.broadcast({ event: 'ratings:changed', payload: { chatId } })
  const ratingService = new RatingService({ store: ratingStore, chats: needs.chats, changed: ratingsChanged, now: () => Date.now() })
  return { ratingStore, ratingService }
}
```

Changes in `app.ts`:
- Call `wireRatings(ctx, { chats })` right before `wireCoach(...)`.
- Pass `ratings: ratingStore` to `wireCoach`.
- In the handler deps object (next to `coach:`), add `ratings: { list: (c) => ratingService.list(c), set: (...a) => ratingService.set(...a), renameAgent: (f, t) => ratingStore.renameAgent(f, t) }`.
- Pass `ratingStore` into `wireAgents`.

Changes in `wiring/agents.ts`:
- `AgentsNeeds` gains `ratingStore: Pick<RatingStore, 'renameAgent'>`.
- In `renameAgent`, after the coach line, add `await ratingStore.renameAgent(from, to).catch(writeFailed('renaming reply ratings'))`.
- Do **not** add it to `removed` or `remembered` (see D1).

Changes in `wiring/coach.ts`:
- `CoachNeeds` gains `ratings: Pick<RatingStore, 'read'>`.
- Pass `ratings: needs.ratings` into `new AgentCoach({...})`.

No cleanup is needed: the store has no timer. `cleanupOrder.test.ts` must stay green.

## 6. Agent Coach changes

### 6a. `zumi-bot-server/backend/src/core/coach/coachCall.ts`
- `CoachCorrection` gains two fields:
  - `rated?: 'up' | 'down'` — the user rated the reply.
  - `note?: true` — `message` is the rating's note, not a typed message.
- In `coachPrompt`, replace the fixed `Reply by ${c.speaker} (${c.agent}):` line with `correctionHead(c)` (exported for tests):
  - when `note` is set: `Reply by S (a), rated thumbs up|thumbs down; the message is the user's note on the rating:`
  - when only `rated` is set: `Reply by S (a), rated thumbs down:`
  - otherwise: the old line, unchanged.
- In `SYSTEM_PROMPT`, add one line before the last line: `'A reply marked "rated thumbs down" is one the user rated bad, "rated thumbs up" one they rated good; the message after it says why. From a thumbs up, a lesson says what to keep doing.'`

**Test** (`backend/tests/core/coachCall.test.ts`):
- The three header forms appear in `coachPrompt` output.
- `coachArgs()`'s system prompt contains `rated thumbs down`.
- `</` in a note is still escaped.

### 6b. `zumi-bot-server/backend/src/core/coach/agentCoach.ts`
- `AgentCoachDeps` gains `ratings: Pick<RatingStore, 'read'>`, with the doc comment "Reply ratings (ratings.md): a note is a correction; a 👎 lets the next typed message past the gate".
- `Snapshot` gains `ratings: Map<string, ReplyRating[]>` (by chatId, tombstones included). `snapshot()` fills it from `(await this.d.ratings.read()).ratings`.
- Add the helper `settledAt(list: ReplyRating[], now: number): number`. It returns the max `updatedAt` among records with `now - updatedAt >= COACH_QUIET_MS`, or `-Infinity` when there are none.
- `qualifies(meta, snap)`: keep the SKIPPED, `inFlight`, pause, running and chat-quiet checks as they are, then:
  ```ts
  const newItems = meta.updatedAt > (meta.coach?.at ?? -Infinity)
  const ratedAt = settledAt(snap.ratings.get(meta.id) ?? [], this.d.now())
  const newRatings = ratedAt > (meta.coach?.ratedAt ?? -Infinity)
  if (!newItems && !newRatings) return false
  // sinces as today
  return Math.max(newItems ? meta.updatedAt : -Infinity, newRatings ? ratedAt : -Infinity) >= Math.min(...sinces)
  ```
- `corrections(meta, items, snap)` gathers `{at, c}` entries:
  1. **The item loop** runs as today, with these changes:
     - Before it, build `downIds`: the itemIds of the chat's live records with `rating === 'down'`.
     - The gate check becomes `if (!correctionGate(item.text) && !downIds.has(reply.id)) continue`.
     - Push `{at: item.ts, c: {..., ...(downIds.has(reply.id) ? {rated: 'down'} : {})}}`.
     - Add `item.id` to the `used` set.
  2. **Fresh ratings.** These are live records with `updatedAt > (meta.coach?.ratedAt ?? -Infinity)` and settled (`now - updatedAt >= COACH_QUIET_MS`). For each one:
     - Skip it unless `snap.coached.has(r.agent)` and `this.chatAgents(meta).includes(r.agent)`.
     - Skip it unless `r.updatedAt > since(r.agent)`.
     - Set `idx` to the item's index. `replyText` is the item's text when the item is a visible assistant item, else `r.reply` (the item may be hidden by Edit or Resend).
     - With a note, push `{at: r.updatedAt, c: {agent, speaker: displayName(agent), reply: replyText, message: r.note, rated: r.rating, note: true}}`.
     - Without a note, act only when `r.rating === 'down'` and `idx >= 0`:
       - `next` is the first item after `idx` that passes `typedByUser`.
       - If there is a `next` and it is not in `used`, push `{at: r.updatedAt, c: {..., message: next.text, rated: 'down'}}` and add it to `used`.
  3. Sort by `at` ascending and return `.slice(-COACH_CORRECTIONS_MAX).map(x => x.c)`.
- **Marker.** Change the signature to `mark(chatId, after, at, ratedAt: number | undefined, signal?)`:
  - It writes `{coach: {after, at, ...(ratedAt !== undefined ? {ratedAt} : {})}}`.
  - Its no-op check also compares `cur.coach.ratedAt === ratedAt`.
- **`inspect`.**
  - Right after the qualifies check, compute `seen.ratedAt`:
    `const s = settledAt(snap.ratings.get(chatId) ?? [], now); const prev = meta.coach?.ratedAt; seen.ratedAt = Math.max(prev ?? -Infinity, s); if (!Number.isFinite(seen.ratedAt)) seen.ratedAt = undefined`.
  - `seen`'s type gains `ratedAt?: number`.
  - Pass `seen.ratedAt` to every `mark` call, including the one in `check()`'s catch path.
- `propose()` is unchanged. Quote validation already reads `c.message`, which is the note for note corrections.

**Tests** (`backend/tests/core/agentCoach.test.ts`; add a `ratings` fake whose `read` returns a mutable `RatingsFile`, and pass it in `make()`):
1. **👎 with a note on an already-read chat** (`meta.coach = {after: lastId, at: meta.updatedAt}`), rated 16 min ago:
   - the chat qualifies, and `read` gets one correction with `message` = the note, `rated: 'down'` and `note: true`;
   - a lesson quoting the note is stored;
   - `metas.get(id).coach.ratedAt` equals the rating's `updatedAt`;
   - a second sweep makes no call.
2. **👍 with a note** gives a correction with `rated: 'up'`.
3. **Bare 👎 in the item loop:** a bare 👎 on `a1`, then the typed message `'try a shorter version'` (it fails the gate) after the marker, makes a correction with `rated: 'down'`.
4. **Bare 👎 on an already-read message:** a bare 👎 on `a1` whose following typed message is *before* the item marker, with a fresh rating, makes a correction from that message, and the message is not used twice.
5. **Bare 👎 with no later message:** no call; the marker gets `ratedAt`.
6. **Unsettled rating:** a rating 5 min old with no new items: not qualified. After `now += 11 * MIN`, it is read.
7. **Coaching off:** a rating whose agent has coaching off gives no correction and no call.
8. **`since`:** a rating whose `updatedAt <= since` is ignored.
9. **Edited note:** a later `updatedAt` makes it read again.
10. **Invented quote:** a lesson whose quote is not in the note is dropped.
11. **Tombstone:** a tombstone after a read rating gives one check and no call, and the marker moves.
12. **Hidden item:** a rated item missing from items uses `r.reply` as the reply.
13. **Room:** a rating by member `b` with coach on, while member `a` has coach off: the correction's `agent` is `b`.

## 7. Sync: `zumi-bot-server/deploy/sync.mjs`
- Add constants copied from `shared/src/ratings.ts` (comment that they must stay equal): `RATINGS_KEPT = 5000` and `RATING_TOMBSTONE_MS = 90 * 86_400_000`.
- Add `export function mergeRatings(local, vps, now)`:
  - Return null when both are null.
  - An entry is usable when `chatId` and `itemId` are non-empty strings, `createdAt` and `updatedAt` are finite numbers, and `rating` is `'up'`, `'down'` or `null`.
  - Join by `` `${chatId}\n${itemId}` ``. The later `updatedAt` wins; a tie goes to local (the PC).
  - Prune as `pruneRatings` does, and return `{v: 1, ratings}`.
- In the pull section, after the coach block:
  ```js
  // Reply ratings: joined by chat and item like coach.json, so a cleared rating stays cleared. 0600 (notes, excerpts).
  if (existsSync(join(vps, 'ratings.json'))) { const merged = mergeRatings(readJson(join(data,'ratings.json'),null), readJson(join(vps,'ratings.json'),null), now()); if (merged) writeAtomic(join(data,'ratings.json'), JSON.stringify(merged), 0o600) }
  ```
- Add `'ratings.json'` to the `sources` push array (after `'coach.json'`) and to the VPS `for f in ...` cp list (after `coach.json`).

**Test** (`backend/tests/sync.test.ts`, next to the `mergeCoach` tests):
- null with null gives null.
- A record only on one side is kept.
- The later `updatedAt` wins either way.
- A tie keeps local.
- A later tombstone beats an older live record.
- Bad entries are dropped (NaN, missing itemId, rating `'meh'`).
- An old tombstone is pruned.
- The cap keeps the newest live records.

## 8. Frontend

### 8a. `zumi-bot-server/frontend/src/net/api.ts`
After `coach`:
```ts
ratings: {
  list: (chatId) => call('ratings:list', chatId),
  set: (chatId, itemId, rating, note) => call('ratings:set', chatId, itemId, rating, note),
  onChanged: (cb) => rpc.on('ratings:changed', (p) => cb(p.chatId))
},
```
Match the payload typing that other `rpc.on` uses take; see how `dispatch:changed` or `picks:changed` read `chatId`. If `tests/net/api.test.ts` enumerates the methods, add `ratings:set` there.

### 8b. `zumi-bot-server/frontend/src/state/ratings.ts` (new, pure)
```ts
export type RateStep = { kind: 'set'; rating: Rating } | { kind: 'clear' }
/** Clicking the active thumb clears; the other one sets it (the note popover opens, empty: a note for 👍 rarely fits 👎). */
export function rateClick(current: Rating | null, clicked: Rating): RateStep
/** The note to send: trimmed, '' -> null; problem from noteProblem. */
export function noteToSend(draft: string): { note: string | null; problem: string | null }
export function notePlaceholder(r: Rating): string   // up: 'What was good? (optional)'; down: 'What went wrong? (optional)'
/** Chip text: the emoji, then the note's first line cut at 60 characters with '…'. */
export function ratingChipText(r: ChatRating): string
export const RATING_EMOJI: Record<Rating, string>    // { up: '👍', down: '👎' }
export function ratingsByItem(list: readonly ChatRating[]): ReadonlyMap<string, ChatRating>
/** The list with this item's rating replaced (null removes it). */
export function withRating(list: readonly ChatRating[], itemId: string, next: ChatRating | null): ChatRating[]
/** A finished assistant reply with text: the only kind that gets thumbs. */
export function rateable(item: ChatItem): boolean    // type 'assistant', turn undefined, text.trim() !== ''
```

**Test** — new `zumi-bot-server/frontend/tests/ratings.test.ts`, covering every function:
- the toggle and switch cases of `rateClick`
- `noteToSend` with whitespace input and with a 501-character input
- the chip cut, multi-line notes and a missing note
- `withRating` add, replace and remove
- `rateable` with a live item, a blank item and a user item

### 8c. `zumi-bot-server/frontend/src/net/useRatings.ts` (new hook)
`useRatings(connected: boolean, chatIds: readonly (string | null | undefined)[]): { byChat: Readonly<Record<string, readonly ChatRating[]>>; rate(chatId: string, itemId: string, rating: Rating | null, note: string | null): Promise<void> }`
- Model it on `useCoach`.
- Make the dependency key with `[...new Set(ids.filter(Boolean))].sort().join('\n')`.
- On connect or key change, load each id (per-chat `seq` guard; a failed fetch keeps the last list).
- Subscribe with `api.ratings.onChanged(chatId => …)`. A tracked chat reloads after a 300 ms debounce, per chat.
- `rate` awaits `api.ratings.set(...)`, then applies `withRating(prev[chatId] ?? [], itemId, result)`.

### 8d. Icons and component
- In `components/MessageIcons.tsx`, add `ThumbUpIcon` and `ThumbDownIcon`: 16×16 viewBox, `stroke="currentColor"`, `strokeWidth="1.4"`, the same style as the others.
- Add the new file `components/RateControl.tsx`:
  - **`RateButtons({ current, onRate, onOpenChange })`** renders two `msg-action` buttons:
    - `data-testid` `rate-up-button` / `rate-down-button`
    - `aria-label` and `data-tip`: `Good reply` / `Bad reply`, or `Remove rating` when that thumb is active
    - `aria-pressed`
  - A click runs `rateClick`:
    - For `set`: call `void onRate(r, null)` and open the popover anchored to the button. Use RemindControl's fixed-anchor rule (upward when `r.top > 240`), `useDismiss` and `useFitInViewport`. The toolbar stays open while the popover is up, through `onOpenChange`.
    - For `clear`: call `void onRate(null, null)`.
  - **`RatingNotePopover({ rating, initial, anchor, onSave, onRemove, onClose })`** (`data-testid="rating-note"`, class `menu rating-note`):
    - a header, `Rated 👍` / `Rated 👎`
    - a `<textarea>` with `notePlaceholder`, autofocused
    - the problem line under it
    - **Save note** (`rating-note-save`, disabled while there is a problem)
    - **Remove rating** (`rating-remove`)
    - Ctrl/Cmd+Enter saves.
  - **`RatingChip({ rating, onEdit })`** (`data-testid="rating-chip"`, class `rating-chip`): a button showing `ratingChipText`, with `data-tip="Edit rating"`. It opens the same popover.
- Add styles for `.rating-chip` and `.rating-note` in `styles/chat.css`, next to `.reactions` and `.remind-menu`. Reuse their tokens and add nothing to `tokens.css`.

### 8e. Wiring through components
- **`MessageActions.tsx` `Props`** gains:
  - `rate?: { current: ChatRating | null; onRate: (rating: Rating | null, note: string | null) => Promise<void> }`, documented as "absent where a reply cannot be rated: island, read-only, a running turn".
  - Render `<RateButtons …/>` right after `<CopyButton>`.
  - Include its open state in the `msg-actions open` condition.
  - Update the component's doc comment, which lists the buttons.
- **`MessageList.tsx` `MessageHandlers`** gains `rate?: { byItem: ReadonlyMap<string, ChatRating>; onRate: (itemId: string, rating: Rating | null, note: string | null) => Promise<void> }`.
  - In `AgentItemView`'s non-read-only assistant branch:
    - `const rated = handlers.rate?.byItem.get(item.id) ?? null`
    - pass `{...(handlers.rate && rateable(item) ? { rate: { current: rated, onRate: (r, n) => handlers.rate!.onRate(item.id, r, n) } } : {})}`
    - render `{rated && handlers.rate && <RatingChip …/>}` after `Reactions`.
  - In the handlers built near line 1116, add `...(ratings && !readOnly ? { rate: { byItem: ratingsByItem(ratings.list), onRate: ratings.onRate } } : {})`.
  - The list component's props gain `ratings?: { list: readonly ChatRating[]; onRate(itemId, rating, note): Promise<void> }`.
  - `liveActions` needs no change: live items fail `rateable`.
- **`ChatView.tsx`** gains the prop `ratings?: …` (same shape) and passes it to `MessageList` only when `!compact`, as `reminders` is passed (line ~741).
- **`App.tsx`**:
  - `const ratings = useRatings(connection === 'connected' && !noApp, [openChatMeta?.id, shownChat?.id, popupChat?.id])`, placed next to `useReminders`.
  - In `chatViewProps`, add `ratings: { list: ratings.byChat[chat.id] ?? NO_RATINGS, onRate: (itemId, r, n) => ratings.rate(chat.id, itemId, r, n).catch(report) }`.
  - Define a module-level `const NO_RATINGS: readonly ChatRating[] = []`.

---

## 9. Docs

1. **New `docs/architecture/ratings.md`** ("Reply ratings"). One paragraph per topic:
   - what it is
   - storage: `ratings.json`, the record shape and caps, tombstones, the 0600 mode, the move-aside
   - the API and its fixed error sentences
   - the UI (`RateControl.tsx`, `state/ratings.ts`, `net/useRatings.ts`, `rate-*` test ids, hidden in compact, read-only and live views)
   - Agent Coach (link to agent-coach.md)
   - Edit, Resend, Fork, and room clone
   - deleted chat and agent rename or delete (D1)
   - Sync (`mergeRatings`)
   - "Proving Ground: later work reads `ratings.json` by agent; no UI yet"
2. **Root `CLAUDE.md`.** The file is 16 316 bytes and `repoDocs.test.ts` caps it at 16 384. Add exactly this line after the Agent Coach line (59 bytes):
   `- [Ratings](docs/architecture/ratings.md): \`core/ratings/\``
   Check it with `wc -c CLAUDE.md` (it must be ≤ 16384). If it is over, drop the `: \`core/ratings/\`` part.
3. **`docs/architecture/agent-coach.md`:**
   - Add a **Ratings.** paragraph: D2 in full, the `ratedAt` marker, settled = 15 min, and the bare-👎 rules.
   - In "When a chat is checked", add the rating qualification.
   - Change the marker description to `{after, at, ratedAt?}`.
   - Mention `correctionHead` and the new system-prompt line under "The call".
4. **`docs/architecture/data.md`:**
   - In the `coach` meta description, add `ratedAt`.
   - Add a short `**Reply ratings.**` paragraph: `ratings.json` (0600, `writeFileAtomic`, records per reply with excerpts, tombstones 90 days, at most 5000 live, synced by chat and item, moved aside as `.bad-<ms>`), with a link to ratings.md.
5. **`docs/architecture/deploy-and-sync.md`:** one sentence after the `coach.json` sentence describing `mergeRatings`.
6. **`docs/architecture/wiring.md`:** no change needed (the new area is one file and one call). Optionally note that `wireRatings` runs before `wireCoach`.
7. **User docs.** Follow the writing rules in `docs/architecture/user-docs.md`: no file names, and UI labels quoted exactly.
   - `zumi-bot-docs/src/content/docs/chatting/chats-and-composer.mdx`: add a section "Rate a reply":
     1. hover a reply, choose 👍 (**Good reply**) or 👎 (**Bad reply**);
     2. optionally type a note and choose **Save note**;
     3. choose the same thumb again, or **Remove rating**, to clear it.
     - Explain that ratings are kept even after the chat is deleted, and that they sync.
   - `zumi-bot-docs/src/content/docs/agents/agent-coach.md`: add to "When it checks" that a 👎 or 👍 with a note is read as a correction (no filter), that a 👎 lets the next message you type count, that a rating is read 15 minutes after you set it, and that a bare 👎 with nothing typed after it is only kept as a rating.

---

## 10. Order of work
Do the steps in this order, and run the listed tests after each one:
1. §1 shared
2. §2 store
3. §3 service
4. §4 handlers
5. §5 wiring
6. §6 coach
7. §7 sync
8. §8 frontend
9. §9 docs

## 11. Verification (run from the repo root)
```bash
npx vitest run zumi-bot-server/shared/tests/ratings.test.ts zumi-bot-server/shared/tests/repoDocs.test.ts
npx vitest run zumi-bot-server/backend/tests/core/ratingStore.test.ts zumi-bot-server/backend/tests/core/ratingService.test.ts
npx vitest run zumi-bot-server/backend/tests/rpc/ratingsHandlers.test.ts zumi-bot-server/backend/tests/rpc/handlerKeys.test.ts zumi-bot-server/backend/tests/rpc/handlers.test.ts
npx vitest run zumi-bot-server/backend/tests/core/agentCoach.test.ts zumi-bot-server/backend/tests/core/coachCall.test.ts
npx vitest run zumi-bot-server/backend/tests/sync.test.ts zumi-bot-server/backend/tests/cleanupOrder.test.ts
npx vitest run zumi-bot-server/frontend/tests/ratings.test.ts zumi-bot-server/frontend/tests/noTitleAttribute.test.ts zumi-bot-server/frontend/tests/stylesheet.test.ts zumi-bot-server/frontend/tests/net/api.test.ts
npm run typecheck
npm run lint
npm test
npm run build -w @zumibot/docs   # user-docs link/leak checks
wc -c CLAUDE.md                  # must be <= 16384
```

## 12. Out of scope
- Proving Ground UI.
- A per-agent query API. For later, add `RatingStore.forAgent(name)` and `ratings:forAgent`; the store shape already supports both.
- Dropping ratings on chat or agent delete.
- Copying ratings on Fork or room clone.
- Any change to `correctionGate`'s word list.

### Critical Files for Implementation
- /home/mhdaljuboori/Developments/AI/ZumiBot/.claude/worktrees/reply-ratings-coach-cf6399/zumi-bot-server/backend/src/core/coach/agentCoach.ts
- /home/mhdaljuboori/Developments/AI/ZumiBot/.claude/worktrees/reply-ratings-coach-cf6399/zumi-bot-server/shared/src/types.ts
- /home/mhdaljuboori/Developments/AI/ZumiBot/.claude/worktrees/reply-ratings-coach-cf6399/zumi-bot-server/backend/src/core/coach/coachStore.ts (pattern for the new ratingStore.ts)
- /home/mhdaljuboori/Developments/AI/ZumiBot/.claude/worktrees/reply-ratings-coach-cf6399/zumi-bot-server/frontend/src/components/MessageList.tsx and MessageActions.tsx
- /home/mhdaljuboori/Developments/AI/ZumiBot/.claude/worktrees/reply-ratings-coach-cf6399/zumi-bot-server/deploy/sync.mjs

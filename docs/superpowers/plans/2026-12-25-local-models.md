# Local models Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run an agent on an Ollama or LM Studio model on the server's own machine, with no text of its chats sent to a hosted model by ZumiBot.

**Architecture:** A new `local` engine drives the existing `runClaude` with its own arguments and environment, pointed at a small relay inside ZumiBot that passes requests to a loopback Messages API. A permanent `private` mark on the chat is set before the first Local turn. Every helper that calls a hosted model must declare whether its text is private, and a test forces every reader of stored chats to have a recorded decision.

**Tech Stack:** TypeScript, Node 22, React 19, Vitest, the `claude` CLI, `playwright-core` for E2E. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-25-local-models-design.md`

## Global Constraints

- The server address is `http:` on a loopback literal or `localhost` only. ZumiBot's own calls to it follow no redirects.
- Every Local run, on either server, goes through its own relay (Task 5A). The CLI gets the relay's address and a random secret, never the model server's address or token.
- The model server token is never in logs, URLs, errors, process arguments or an RPC answer.
- `private` is stored before the first Local turn, copied by forks and never cleared.
- A Local run never falls back to a normal Claude run.
- Tools are `""` for `none` and `Read,Edit,Write,Bash,Glob,Grep` for `core`. Web tools are never included.
- Window limits: under 8,000 tokens refused; under 32,000 refuses `core`; an unknown window is never guessed.
- Output limit: `min(8192, floor(window / 4))`.
- Only Ask permissions (`manual`) is offered.
- Never add `--dangerously-skip-permissions` or `bypassPermissions`.
- Fixed texts live in `LOCAL_TEXT` (Task 3), copied exactly from there.
- Before the first test run, link `@zumibot/*` into the worktree's `node_modules`; otherwise tests run the main checkout's code.
- Do not commit. The user commits. Each task ends by staging its reviewed files with `git add`, so the next task's diff stands alone.

Unless a step says otherwise, paths below start at `zumi-bot-server/`, and commands run from the repo root.

## Review Focus

1. The user's `~/.claude/settings.json` sets `ANTHROPIC_BASE_URL`: the run still reaches only the local server (Tasks 5 and 10).
2. An agent is switched from Local to Claude while its chat has queued or `/later` messages: they are refused, not sent to Claude (Task 2).
3. The model server stops mid-reply: the partial reply stays and the fixed "can't reach" text follows (Task 7).
4. The server restarts between two turns with a smaller window: the next turn is checked again, not run on the cached window (Task 4).
5. Two Local chats run at once: each has its own settings file, and finishing one does not remove the other's (Task 5).

## File map

| File | Responsibility |
|---|---|
| `shared/src/localModels.ts` | Types, address check, window rules, fixed texts |
| `shared/src/privateChat.ts` | `isPrivateChat`, the engine check, the title |
| `backend/src/core/local/localStore.ts` | `local.json`, 0600: address, token |
| `backend/src/core/local/localServer.ts` | Talks to Ollama and LM Studio: models, window |
| `backend/src/core/local/localArgs.ts` | Arguments, environment and the private run files |
| `backend/src/core/local/localRelay.ts` | One run's relay to the model server |
| `backend/src/core/engines/localEngine.ts` | The adapter |
| `backend/src/wiring/local.ts` | Builds the three above |
| `backend/src/rpc/handlers/localHandlers.ts` | `local:*` methods |
| `frontend/src/components/LocalModelsSettings.tsx` | Settings page |
| `frontend/src/state/localModels.ts` | Its pure rules, and Agent Studio's |
| `e2e/localModels.e2e.mjs`, `e2e/localProbe.mjs` | Leak test; real-model probe |

---

### Task 1: Real-model check (gate)

**Needs the user's OK** to install Ollama and LM Studio and download a model. Without it, stop here.

**Files:**
- Create: `e2e/localProbe.mjs`, `backend/tests/fixtures/local/*.json`, `../docs/superpowers/verification/2026-12-25-local-models.md`
- Modify: `../package.json` (script `probe:local`)

**Interfaces:**
- Produces: `npm run probe:local -- --url <address> --model <id>`; captured server answers for Task 4.

- [ ] **Step 1: Write the probe.** It runs `claude` with exactly the flags and variables of Task 5 against a temporary `CLAUDE_CONFIG_DIR` and a temporary working folder, and prints PASS or FAIL for each check:
  1. `reply`: a text answer arrives.
  2. `resume`: a second run with `--resume` recalls a word given in the first.
  3. `approval`: with core tools, a request to write `probe.txt` raises a `can_use_tool` control request; after allow, the file exists.
  4. `deny`: after deny, the file does not exist.
  5. `stop`: an interrupt ends the process within 10 seconds.
  6. `compact`: `/compact` ends with a success result, and a later resume works.
  7. `thinking`: a reply arrives with the CLI's default thinking settings; if it fails, retry with `MAX_THINKING_TOKENS=0` and print which one worked.
- [ ] **Step 2: Run it on both servers.** Use a tool-capable model with a 32k window. Expected: seven PASS lines each.
- [ ] **Step 3: Capture server answers** as fixtures, with no personal model names or paths. Ollama: `/api/tags`, `/api/ps` before and after a load, `/api/show`, and a cloud model's entry if one can be listed. LM Studio: its model list with one loaded and one not.
- [ ] **Step 4: Write the verification file:** versions, results, the field that holds the configured window on each server, the field that marks an Ollama cloud model, and the working thinking setting.
- [ ] **Step 5: Decide.** If `reply`, `resume`, `approval`, `deny` or `stop` fails on both servers, stop and return to the user. If one server fails, ask whether to ship with the other only. If `compact` fails, set the `compact` cap to `false` in Task 3.

---

### Task 2: Private chats

This lands before any Local run exists. Tests set the mark by hand.

**Files:**
- Create: `shared/src/privateChat.ts`, `shared/tests/privateChat.test.ts`, `backend/tests/core/privateReaders.test.ts`, `backend/tests/core/privateHelpers.test.ts`
- Modify: `shared/src/types.ts` (`ChatMeta`), `backend/src/core/chat/moderator.ts` (`runJsonCall`) and all its callers, `backend/src/core/chat/roomSummary.ts`, `backend/src/core/workflows/bareCalls.ts`, `backend/src/core/chat/chatService.ts` (the engine lookup near line 2649, and both `approvalRisk` calls), `backend/src/core/chat/fork.ts`, `backend/src/core/chat/chatTitleService.ts`, `backend/src/core/notify/notifyService.ts`, and the readers in the table below

**Interfaces:**
- Produces:
```ts
// ChatMeta
private?: true // a Local agent has run here: never sent to a hosted model; never cleared (local-models.md)

// shared/src/privateChat.ts
export const PRIVATE_REFUSAL =
  'This chat is private to your local model. Start a new chat to use another engine.'
export const isPrivateChat: (m: Pick<ChatMeta, 'private'> | null | undefined) => boolean
export function privateRefusal(m: Pick<ChatMeta, 'private'>, engine: Engine): string | null
export function privateTitle(firstMessage: string): string // first line, whitespace joined, at most 60 characters, cut at a word

// runJsonCall gains a required field; the run* wrappers that take chat text pass it through
source: 'private' | 'open'
```

- [ ] **Step 1: Write the failing shared tests**
```ts
expect(privateRefusal({ private: true }, 'claude')).toBe(PRIVATE_REFUSAL)
expect(privateRefusal({}, 'claude')).toBeNull()
expect(privateTitle('Fix  the login\nmore')).toBe('Fix the login')
expect(privateTitle('word '.repeat(40)).length).toBeLessThanOrEqual(60)
```
- [ ] **Step 2: Write the failing guard test** (`privateHelpers.test.ts`). For each `run*` wrapper that takes chat text, call it with `source: 'private'` and a `bin` that writes a marker file. Assert the result is `null` and the marker does not exist. Repeat with `source: 'open'` and assert that the marker exists.
- [ ] **Step 3: Write the failing reader test** (`privateReaders.test.ts`). It finds every file under `backend/src` containing `loadItems(` or `feed.peek(` and compares the set with a table in the test: `Record<string, 'local-only' | 'skips-private' | 'own-chat'>`. A file missing from the table fails with "Decide what this reader does with private chats". Each `skips-private` entry names the test that proves it.
- [ ] **Step 4: Write the failing chat tests** in `chatService.test.ts`:
  - `refuses a private chat on Claude`: the error item is `PRIVATE_REFUSAL` and the runner is never called. Repeat for a queued message and a due `/later` message.
  - `a private chat asks for no risk guess`: the `approvalRisk` spy is never called.
  - In `fork.test.ts`: a fork of a private chat has `private: true`.
- [ ] **Step 5: Run them.** `npx vitest run --project backend -t private` and `npx vitest run zumi-bot-server/shared/tests/privateChat.test.ts`. Expected: FAIL.
- [ ] **Step 6: Implement the mark and guard.** In ChatService, check `privateRefusal(meta, engine)` directly after `chatEngineOf(meta)`, where the to-do refusal already throws, so nothing is stored or run. `runJsonCall` returns `Promise.resolve(null)` for `'private'` before it spawns. Let typecheck list its callers. A caller working on one chat passes that chat's mark. A caller with no chat text passes `'open'`. A caller mixing chats leaves private ones out first.
- [ ] **Step 7: Implement the readers:**

| Reader | Private chat |
|---|---|
| `coach`, `autoskill`, `twin`, `noteTaker` | Left out where the chat list is read, and again before items load |
| `recallService` search and read | Left out; reading by id answers as if the chat did not exist |
| `automationService` transcript | The same |
| `attachmentsHandlers` chat reference | Refused: "Private chats can't be attached to another chat." |
| `replyOptionsService`, `catchUpService`, `rewriteService`, `tour`, acknowledgements | Not started |
| `chatTitleService` | `privateTitle` of the first message at once; Rename with AI answers `null` |
| `courier` (teleport), `peerReplies`, `channelService`, `embedService`, `guestHandlers` | Refused or left out |
| `sideQuestions`, `councilService`, `groupService`, `routineRunner`, `workflowAgentSteps` | Refused with `PRIVATE_REFUSAL` |
| `notifyService` | Title is the agent's name; the body keeps its fixed text. A reminder says "Open ZumiBot to read it", also after its chat is deleted |
| Search, export, welcome-back, file changes, lineage, X-ray, usage, pickers, processes, chat store | `local-only`: no hosted model sees them |

- [ ] **Step 8: Run everything.** `npm test && npm run typecheck && npm run lint`. Expected: PASS.
- [ ] **Step 9: Stage the reviewed files.**

---

### Task 3: The engine's name, caps and agent file

**Files:**
- Create: `shared/src/localModels.ts`, `shared/tests/localModels.test.ts`
- Modify: `shared/src/engine.ts`, `shared/src/frontmatter.ts`, `shared/src/chatModel.ts`, `shared/src/chatRun.ts`, `backend/src/core/agents/agentSaveChecks.ts`, every `switch (engine)` typecheck reports; tests beside each

**Interfaces:**
- Produces:
```ts
// engine.ts: Engine and Provider gain 'local'; ENGINE_LABEL.local = 'Local'. SWITCH_ENGINES does not gain it.
// AgentFields
localTools: 'none' | 'core' | null // null = absent = none
localContext: number | null        // whole tokens, 1,000 to 10,000,000

// localModels.ts
export type LocalTools = 'none' | 'core'
export const LOCAL_CORE_TOOLS = ['Read', 'Edit', 'Write', 'Bash', 'Glob', 'Grep'] as const
export const LOCAL_MIN_CONTEXT = 8_000
export const LOCAL_CORE_CONTEXT = 32_000
export const LOCAL_GOOD_CONTEXT = 64_000
export const LOCAL_PRESETS = { ollama: 'http://127.0.0.1:11434', lmstudio: 'http://127.0.0.1:1234' } as const
export function localAddress(v: unknown): string | null // the origin, or null when refused
export const localMaxOutput: (context: number) => number
export const looksLikeClaude: (model: string) => boolean // contains claude, opus, sonnet, haiku or fable, any case
export function contextRefusal(context: number | null, tools: LocalTools): string | null
export const LOCAL_TEXT = {
  unreachable: "Can't reach your local model server. Start Ollama or LM Studio, then try again.",
  noModel: "This model isn't installed on your local server. Pick another in Agent Studio.",
  cloud: "This model runs in the cloud, so it can't be used by a Local agent.",
  claudeName: 'Rename this model on your server: Claude Code would mistake it for a Claude model.',
  address: 'The address must be http:// on this machine, such as http://127.0.0.1:11434.',
  small: "This model's context is too small to chat. Set it to at least 8,000 tokens in Ollama or LM Studio.",
  smallForTools: "This model's context is too small for cards. Set it to at least 32,000 tokens, or choose Chat only.",
  unknownContext: "ZumiBot can't read this model's context size. Enter it in Agent Studio.",
  needsModel: 'A Local agent needs a model.',
  oldCli: 'Local agents need a newer Claude Code. Update it, then try again.',
  failed: 'The local model stopped with an error.',
  board: 'The board is shared: your other agents can read this card.'
} as const
```
- Caps that are `true`: `pause`, `compact`, `rewind`, `files`, `steer`, `resend`, `fork`, `models`, `bridges`. All others are `false`.

- [ ] **Step 1: Write failing tests**
```ts
expect(localAddress('http://localhost:11434/')).toBe('http://localhost:11434')
expect(localAddress('http://[::1]:1234')).toBe('http://[::1]:1234')
for (const bad of ['https://ollama.com', 'http://192.168.1.10:11434', 'http://127.0.0.1.evil.com', 'http://u:p@127.0.0.1', 'http://127.0.0.1/x', 'http://127.0.0.1?x=1'])
  expect(localAddress(bad)).toBeNull()
expect(localMaxOutput(32_000)).toBe(8_000)
expect(localMaxOutput(128_000)).toBe(8_192)
expect(contextRefusal(7_999, 'none')).toBe(LOCAL_TEXT.small)
expect(contextRefusal(8_000, 'none')).toBeNull()
expect(contextRefusal(31_999, 'core')).toBe(LOCAL_TEXT.smallForTools)
expect(contextRefusal(null, 'none')).toBe(LOCAL_TEXT.unknownContext)
expect(looksLikeClaude('my-Claude-distill')).toBe(true)
expect(looksLikeClaude('qwen3.5:9b')).toBe(false)
```
  Also test that frontmatter reads and writes both keys and preserves the rest of the file, that an unreadable value reads as `null`, that `modeFits('local', 'auto')` is `false`, and that saving a Local agent without a model answers `LOCAL_TEXT.needsModel`.
- [ ] **Step 2: Run them.** `npx vitest run zumi-bot-server/shared/tests`. Expected: FAIL.
- [ ] **Step 3: Implement the shared parts.** `modelFits('local', m)` accepts a plain model id, including `/`, `:` and `.`, and refuses `looksLikeClaude`. No effort fits Local.
- [ ] **Step 4: Fill in every switch typecheck reports.** Refusal sentences follow the existing pattern, with "runs on a local model". Until Task 7, ChatService answers a Local turn with `LOCAL_TEXT.unreachable` and starts nothing. Also search for `'grok'` in the 20 files that name it, since lists and `if` tests are not caught by typecheck.
- [ ] **Step 5: Run everything.** `npm test && npm run typecheck && npm run lint`. Expected: PASS.
- [ ] **Step 6: Stage the reviewed files.**

---

### Task 4: Settings store and model server client

**Files:**
- Create: `backend/src/core/local/localStore.ts`, `backend/src/core/local/localServer.ts`, `backend/src/core/local/CLAUDE.md`, `backend/src/wiring/local.ts`, `backend/src/rpc/handlers/localHandlers.ts`; tests `backend/tests/core/local/{localStore,localServer}.test.ts`, `backend/tests/rpc/localHandlers.test.ts`
- Modify: `shared/src/types.ts` (`ZumiBotApi.local`), `backend/src/app.ts`, `backend/src/rpc/handlers.ts`, `backend/src/rpc/handlers/deps.ts`, `backend/src/rpc/embedGuard.ts`, `backend/src/core/backup/backupScope.ts` (beside `jev.json`), `frontend/src/net/api.ts`, `backend/tests/rpc/handlerKeys.test.ts`

**Interfaces:**
- Consumes: `localAddress`, `LOCAL_TEXT`, `looksLikeClaude` (Task 3); fixtures (Task 1).
- Produces:
```ts
// shared
export interface LocalStatus { address: string | null; tokenSet: boolean }
export interface LocalModel { id: string; cloud: boolean; context: number | null }
export type LocalCheck =
  | { ok: true; kind: 'ollama' | 'lmstudio'; models: LocalModel[] }
  | { ok: false; error: string }
// ZumiBotApi.local
status(): Promise<LocalStatus>
save(patch: { address?: string | null; token?: string | null }): Promise<LocalStatus>
check(): Promise<LocalCheck>

// backend
class LocalStore { status(); save(patch); connection(): Promise<{ address: string; token: string | null } | null> }
class LocalServer {
  check(): Promise<LocalCheck>
  ready(model: string, signal: AbortSignal): Promise<
    { ok: true; address: string; token: string | null; context: number | null } | { ok: false; error: string }>
}
```

- [ ] **Step 1: Write failing store tests.** Follow `jevStore.test.ts`: the file mode is 0600, `status()` never holds the token, changing the address clears the token, a refused address throws `LOCAL_TEXT.address`, and an address edited into the file by hand is refused by `connection()`.
- [ ] **Step 2: Write failing client tests** against an in-test HTTP server that serves the Task 1 fixtures:
  - Both kinds are recognised and their models listed.
  - `ready` loads the model if needed and returns the configured window, never the model's maximum.
  - A missing model, a cloud model, a Claude-like name and a closed port give their `LOCAL_TEXT`.
  - A redirect to a second server is not followed, and that server receives nothing.
  - Two `ready` calls with the window changed between them return both values, so nothing is cached.
  - An answer over 2 MB, or one that is not JSON, gives `unreachable`.
- [ ] **Step 3: Run them.** `npx vitest run zumi-bot-server/backend/tests/core/local`. Expected: FAIL.
- [ ] **Step 4: Implement.** Use `fetch` with `redirect: 'error'`. Listing times out after 3 seconds. Loading times out after 5 minutes and obeys `signal`. Send the token only as `Authorization: Bearer`.
- [ ] **Step 5: Add the handlers and wiring.** `local:save` accepts only `address` and `token`, and its errors never quote either value. Guests and embeds get none of these methods.
- [ ] **Step 6: Run everything.** `npm test && npm run typecheck && npm run lint`. Expected: PASS.
- [ ] **Step 7: Stage the reviewed files.**

---

### Task 5: Arguments, environment and run files

**Files:**
- Create: `backend/src/core/local/localArgs.ts`, `backend/tests/core/local/localArgs.test.ts`

**Interfaces:**
- Consumes: `buildArgs` and `mergeInlineJson` (`claudeRunner.ts`), `localMaxOutput`, `LOCAL_CORE_TOOLS`.
- Produces:
```ts
export interface LocalLaunch {
  address: string; secret: string // the relay's (Task 5A), never the model server's
  model: string; context: number; tools: LocalTools
  agent: { name: string; description: string; body: string }
}
export function localRunEnv(base: NodeJS.ProcessEnv, l: LocalLaunch): NodeJS.ProcessEnv
export function localArgs(args: readonly string[], l: LocalLaunch, files: { settings: string; agents: string }): string[]
export function localSettings(args: readonly string[], l: LocalLaunch): string // merged JSON, address and secret in `env`
export async function writeRunFiles(l: LocalLaunch, settings: string): Promise<{ settings: string; agents: string; remove(): Promise<void> }>
```

- [ ] **Step 1: Write failing tests**
```ts
const env = localRunEnv({ PATH: '/bin', ANTHROPIC_API_KEY: 'real', CLAUDE_CODE_OAUTH_TOKEN: 'real', CLAUDE_CODE_USE_BEDROCK: '1' }, launch)
expect(JSON.stringify(env)).not.toContain('real')
expect(env.CLAUDE_CODE_USE_BEDROCK).toBeUndefined()
expect(env).toMatchObject({
  PATH: '/bin', ANTHROPIC_API_KEY: '', ANTHROPIC_BASE_URL: launch.address,
  ANTHROPIC_AUTH_TOKEN: launch.secret,
  API_TIMEOUT_MS: '1800000', CLAUDE_STREAM_IDLE_TIMEOUT_MS: '1800000', CLAUDE_ENABLE_BYTE_WATCHDOG: '0',
  ANTHROPIC_DEFAULT_HAIKU_MODEL: launch.model, CLAUDE_CODE_SUBAGENT_MODEL: launch.model,
  CLAUDE_CODE_MAX_CONTEXT_TOKENS: '32000', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8000',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_ATTRIBUTION_HEADER: '0'
})
```
  Also test:
  - `localArgs` holds `--setting-sources ''`, `--strict-mcp-config`, `--model`, the right `--tools` value, one `--settings <file>` and one `--agents <file>`.
  - The secret appears in no argument.
  - The vault guard and pause hooks given in several `--settings` values are all in the merged file.
  - The agents file's prompt ends with `You run on the model <id>.`
  - Run files are 0600 in a 0700 folder of their own. Removing one run's files leaves another's.
- [ ] **Step 2: Run them.** `npx vitest run zumi-bot-server/backend/tests/core/local/localArgs.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Take the arguments `buildArgs` returned, so its flags are not repeated here. Keep `--disallowedTools` last, since it takes every value after it. Put the same provider variables in the settings file's `env` as in the process environment. No thinking variable is needed: Task 1 passed with the defaults. The three time limits are there because a CPU reads about 47 tokens a second, so a nearly full 32k window needs about 11 minutes and the CLI gives up on response headers after 10. They come from the CLI's documentation and have not been measured.
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Stage the reviewed files.**

---

### Task 5A: The relay

Task 1 found that the CLI puts `role: "system"` entries inside `messages` for a model it does not know. LM Studio's template for the tested model rejects them, and the CLI retries without showing an error. When a server answers `400` with `messages.N: Unexpected role "system"`, the CLI resends that text in user messages. The relay gives that answer itself.

**Files:**
- Create: `backend/src/core/local/localRelay.ts`, `backend/tests/core/local/localRelay.test.ts`
- Modify: `e2e/localProbe.mjs` (use the product's relay; `--direct` skips it)

**Interfaces:**
- Produces:
```ts
export interface LocalRelay {
  address: string // http://127.0.0.1:<port>
  secret: string // 32 random bytes, hex
  failure(): 'unreachable' | 'server' | null // the last request's; null after one that worked
  close(): Promise<void> // ends open requests on both sides
}
export function startLocalRelay(to: { address: string; token: string | null }): Promise<LocalRelay>
```
Only `node:` imports and syntax Node can strip, so the probe can import the `.ts` file.

- [ ] **Step 1: Write failing tests** against an in-test model server:
  - A `messages` entry with `role: "system"` gets `400`, type `invalid_request_error`, message `messages.<index>: Unexpected role "system".`, and the model server receives nothing. The top-level `system` field passes.
  - Any other body arrives byte for byte, and a streamed answer arrives in pieces, not all at the end.
  - The model server gets its own token as `Authorization: Bearer`, or no credential when there is none. It never gets the secret, `x-api-key` or a cookie.
  - A wrong or missing secret gets `401`. A request with an `Origin` header gets `403`. Anything but `POST /v1/messages` (a query is allowed) gets `404`. None reach the model server.
  - A redirect is not followed or passed on: the answer is `400` and `failure()` is `'server'`.
  - A `5xx` becomes a `400` with the fixed text `The local model server failed.`, so the CLI stops retrying. `failure()` is `'server'`. Other `4xx` answers pass unchanged, since the CLI reads their wording when a chat is too long.
  - A closed port gets the same fixed `400`, and `failure()` is `'unreachable'`. A connection lost mid-reply also sets `'unreachable'` and ends the answer.
  - A client that disconnects ends the request to the model server, so Stop frees the model.
  - A body over 64 MB gets `413`. `close()` leaves no listening port and no open request.
- [ ] **Step 2: Run them.** `npx vitest run zumi-bot-server/backend/tests/core/local/localRelay.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with `node:http` on `127.0.0.1`, port 0. Use `http.request`, not `fetch`, whose own limit cuts off a slow first answer. Set no timeouts on either side. Compare the secret with `timingSafeEqual`. Log no body, address or token.
- [ ] **Step 4: Run the tests again,** then the probe through the relay on both servers. Expected: PASS, seven checks and the leak line on each.
- [ ] **Step 5: Stage the reviewed files.**

---

### Task 6: The adapter

**Files:**
- Create: `backend/src/core/engines/localEngine.ts`, `backend/tests/core/local/localEngine.test.ts`
- Modify: `backend/src/core/chat/claudeRunner.ts` (`RunOptions`)

**Interfaces:**
- Consumes: Task 4's `LocalServer.ready`, Task 5's functions, Task 5A's `startLocalRelay`, `claudeResume` (`claudeEngine.ts`).
- Produces:
```ts
export interface LocalTurnConfig extends ClaudeTurnConfig {
  agent: LocalLaunch['agent']; tools: LocalTools; contextOverride: number | null
}
export function localEngine(d: {
  caps(): EngineCaps
  locate(): Promise<string | null>
  ready: LocalServer['ready']
  relay: typeof startLocalRelay
  supports(bin: string): Promise<boolean> // --help lists --setting-sources, --strict-mcp-config, --agents and --tools
  baseEnv(): NodeJS.ProcessEnv
  run(o: RunOptions): RunHandle
}): EngineAdapter<LocalTurnConfig>
// RunOptions gains: privacy?: 'private-local' | 'private'
```
`runClaude` answers `privacy: 'private'` with `spawnError: PRIVATE_REFUSAL` and starts nothing. Only `localEngine` passes `'private-local'`. Task 7 passes `'private'` from the Claude run in ChatService and the side run in `wiring/side.ts` whenever the chat is private, as a second lock behind Task 2's refusal.

- [ ] **Step 1: Write failing tests**, with fakes for every dependency:
  - A ready server starts one run with Task 5's arguments and environment.
  - `ready` failing, a small window, or `supports` answering false ends with that text as `spawnError`, and `run` is never called.
  - `contextOverride` is used only when `ready` returns `null`.
  - `stop()` during `ready` aborts it and ends as stopped, with no run.
  - A steer sent during `ready` is delivered once the run starts.
  - The relay starts after `ready`, and the run gets its address and secret. The model server's token is in no argument, variable or run file.
  - A failed run whose relay says `'unreachable'` ends with `LOCAL_TEXT.unreachable`, and with `'server'` ends with `LOCAL_TEXT.failed`.
  - The relay is closed and the run files are removed after a success, an error, a stop and a spawn failure.
  - The result's cost is removed before the caller sees it.
- [ ] **Step 2: Run them.** `npx vitest run zumi-bot-server/backend/tests/core/local/localEngine.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `localEngine`** and the `privacy` check. The handle returns at once and does its waiting inside `done`.
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Stage the reviewed files.**

---

### Task 7: Chatting with a Local agent

**Files:**
- Modify: `backend/src/core/chat/chatService.ts`, `backend/src/app.ts` (near line 713), `backend/src/wiring/{engines,local}.ts`
- Create: `backend/tests/core/chatServiceLocal.test.ts`, following `chatServiceGrok.test.ts`

**Interfaces:**
- Consumes: `localEngine`, `privateRefusal`, `LOCAL_TEXT`.
- Produces: `localBridges(meta: ChatMeta): { todo: boolean }`, true only with `meta.task` and `localTools: core`.

- [ ] **Step 1: Write failing tests**
  - `marks the chat private before the run`: the fake runner reads the store when it starts and sees `private: true`.
  - `an old Claude chat turns private`: its Claude session is dropped and the turn is seeded from history.
  - `the mark survives an engine change`: switching the agent to Claude refuses the next message.
  - `a plain chat gets no bridge`: no `--mcp-config` argument, and none of the bridge system texts.
  - `a card's chat with core tools gets to-dos only`.
  - `a server lost mid-reply keeps the text`: the partial reply is stored, then `LOCAL_TEXT.unreachable`.
  - `other failures show LOCAL_TEXT.failed`, never raw CLI output.
  - `an Auto chat runs as manual`, and a Bash call raises an approval card.
  - `usage records tokens and no cost`.
  - `a private chat's Claude and side runs carry privacy: 'private'`.
- [ ] **Step 2: Run them.** `npx vitest run zumi-bot-server/backend/tests/core/chatServiceLocal.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Write the mark with `store.patchInPlace` straight after the engine lookup and Task 2's check, and stop the turn if that write fails. Replace `caps.bridges` at each bridge site with a per-bridge check that Local answers through `localBridges`. Treat Local like Claude for the session point, prompt uuid, missing session and temp folder. Pass no vault keys. Set `privacy: 'private'` on the Claude and side runs of a private chat (Task 6).
- [ ] **Step 4: Run everything.** `npm test && npm run typecheck && npm run lint`. Expected: PASS.
- [ ] **Step 5: Stage the reviewed files.**

---

### Task 8: Settings page and Agent Studio

**Files:**
- Create: `frontend/src/components/LocalModelsSettings.tsx`, `frontend/src/state/localModels.ts`, `frontend/tests/localModels.test.ts`
- Modify: `frontend/src/components/{Settings,AgentForm}.tsx`, `frontend/src/state/{settings,settingsSearch,route,agentEngine}.ts`, `frontend/tests/{agentEngine,settings,settingsSearch}.test.ts`

**Interfaces:**
- Consumes: `api.local.*`, `LocalCheck`, `LOCAL_*` constants.
- Produces:
```ts
export function localModelChoices(model: string | null, check: LocalCheck | null): { value: string; label: string; disabled: boolean; title?: string }[]
export function localNote(context: number | null, tools: LocalTools): string | null
```

- [ ] **Step 1: Write failing tests**
  - Cloud and Claude-like models are disabled, with their `LOCAL_TEXT` as title. A saved model that is not installed stays listed.
  - `localNote(40_000, 'core')` is `Long cards may struggle below 64,000 tokens.`; it is `null` at 64,000; a small window returns `contextRefusal`'s text.
  - Switching to or from Local clears the model.
  - Searching settings for `ollama`, `lm studio` or `offline` finds Local models.
- [ ] **Step 2: Run them.** `npx vitest run --project frontend`. Expected: FAIL.
- [ ] **Step 3: Build the settings page,** following `JevSettings.tsx`: preset buttons, address, write-only token, **Save** and **Test**. Test shows the server's name, its models and their windows, or the fixed error.
- [ ] **Step 4: Build the Agent Studio part:** Engine **Local**, the model list, **Chat only** and **Chat and simple cards**, and a context field shown only when the window is unknown. Below them: "Private: ZumiBot does not send this agent's chats to hosted models." With `core`, add: "Commands you approve can still use the network."
- [ ] **Step 5: Check it in the browser** in light and dark, at desktop and phone width, with a stand-in server. Close every browser process afterwards.
- [ ] **Step 6: Run everything.** `npm test && npm run typecheck && npm run lint`. Expected: PASS.
- [ ] **Step 7: Stage the reviewed files.**

---

### Task 9: Chat controls and cards

**Files:**
- Modify: `frontend/src/state/localModels.ts` and its test; the composer, chat menu, `ToolRun.tsx`, `TodoCard.tsx`, the `#` list (`state/refInput.ts`) and the member, routine, workflow and voice agent pickers; `backend/src/http/{voice,speech}.ts` and their callers; `backend/src/app.ts` (`routeComment`); `backend/src/wiring/autopilot.ts`

**Interfaces:**
- Produces:
```ts
export function privateControls(meta: Pick<ChatMeta, 'private'>): { hostedVoice: boolean; aiRename: boolean; continueOn: boolean } // all false when private
export function waitingText(engine: Engine, hasOutput: boolean): string // 'Loading the model' for Local before output, else 'Thinking…'
```

- [ ] **Step 1: Write failing tests** for both functions, and:
  - Private chats are missing from `refOptions`.
  - A Local agent is missing from the pickers for rooms, routines, workflows and voice requests. The server refuses one sent anyway.
  - The voice and speech routes take a chat id, and refuse a private one before calling the hosted service. A request from a chat with no id is refused.
  - `jev:suggestAgent` is not called while a Local agent is chosen for a new chat, since it sends the typed text to OpenRouter.
  - A card assigned to a Local agent runs no comment routing or AI review.
  - A Local agent with `none` can't be given a card: "Choose Chat and simple cards for this agent in Agent Studio first."
- [ ] **Step 2: Run them.** `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Before a chat exists, the voice check uses the chosen agent's engine. Show `LOCAL_TEXT.board` on a card given to a Local agent. Hide a control instead of showing one that always refuses.
- [ ] **Step 4: Check in the browser:** a new Local chat, a private chat whose agent moved to Claude, and a card. Close every browser process afterwards.
- [ ] **Step 5: Run everything.** `npm test && npm run typecheck && npm run lint`. Expected: PASS.
- [ ] **Step 6: Stage the reviewed files.**

---

### Task 10: Leak test

**Files:**
- Create: `e2e/localModels.e2e.mjs`, `e2e/fixtures/localModelServer.mjs`
- Modify: `../package.json` (`e2e:local`, and add it to `e2e`)

**Interfaces:**
- Consumes: the built server and the real `claude` CLI. No hosted model is called.

- [ ] **Step 1: Write the stand-in servers.** The local one answers the Messages API and Ollama's list and window requests, and can ask for a `Write` call. Like LM Studio, it answers `500` to a `role: "system"` entry in `messages`. The hosted one records everything it receives.
- [ ] **Step 2: Write the test.** Use a temporary home whose `.claude/settings.json` sets `ANTHROPIC_BASE_URL` to the hosted stand-in, and start ZumiBot with the same variable, so stray helper calls land there too. Put a unique phrase in every message. Turn on AI titles, reply suggestions and acknowledgements. Then run: a chat, a second turn, an approved write, Rename with AI by RPC, Compact, a fork, a card, and a send after moving the agent to Claude.
- [ ] **Step 3: Assert:**
  - The phrase never reaches the hosted stand-in, and neither does any request during the Local steps.
  - The last send is refused with `PRIVATE_REFUSAL`.
  - **Control:** one ordinary Claude chat does reach the hosted stand-in, which proves the trap works.
  - The local stand-in never receives a `role: "system"` entry.
  - No run files, relay ports or `claude` processes are left.
- [ ] **Step 4: Prove the test can fail.** Remove the address from the settings file and `--setting-sources` for one run. Expected: FAIL. Restore both. Expected: PASS.
- [ ] **Step 5: Run** `npm run e2e:local`, then `npm run e2e`. Expected: PASS.
- [ ] **Step 6: Stage the reviewed files.**

---

### Task 11: Docs and final check

**Files:**
- Create: `../docs/architecture/local-models.md` (at most 16 KB), a user page in `../zumi-bot-docs/`
- Modify: `../CLAUDE.md`, `../CHANGELOG.md`, `../docs/architecture/{engines,data,jev,e2e}.md`

- [ ] **Step 1: Write the architecture doc:** the promise, the run, the private mark, the reader table from Task 2, window rules, and the honest limits from the spec.
- [ ] **Step 2: Write the user page:** set up Ollama and LM Studio, raise the context, pick a model, what is off, and what "private" does and does not cover.
- [ ] **Step 3: Update the rest.** Add the `CLAUDE.md` pointer, `local.json` in `data.md`, and `probe:local` to the checks run after a Claude Code update.
- [ ] **Step 4: Run the probe again** through the finished build on both servers. Add the results to the verification file.
- [ ] **Step 5: Run the final checks.** `npm test && npm run typecheck && npm run lint && npm run build && npm run e2e:local`. Expected: PASS.
- [ ] **Step 6: Review the whole change** against the spec, one line at a time, then stage it for the user to commit.

# Local models and private chats

**The promise:** ZumiBot never sends the text of a Local agent's chat to Claude or any other hosted model. An agent with `provider: local` runs on Ollama or LM Studio on the machine the server runs on. Each choice below serves that sentence. Design: `docs/superpowers/specs/2026-12-25-local-models-design.md`. Real-model results: `docs/superpowers/verification/2026-12-25-local-models.md`.

## Settings and the agent file

- **Settings › Local models** (`LocalModelsSettings.tsx`, `/settings/local`, RPCs `local:status|save|check`) keeps one address and an optional token in `local.json` (`localStore.ts`, 0600). The token goes in and never comes back out: not to the UI, a log or an error.
- `localAddress` (`shared/src/localModels.ts`) accepts only `http://` on `localhost`, `127.x.x.x` or `[::1]`, as typed. It is checked on save and on every read, so an address written into the file by hand can't send a chat away.
- Agent file: `provider: local`, a required `model:`, `localTools: none | core` (absent = `none`) and `localContext:` for a server that does not report a window. Agent Studio shows them in `LocalCard.tsx` as **Chat only** and **Chat and simple cards**.
- `localServer.ts` reads the model list and the window in use before every run, with no cache. Ollama: `/api/tags`, `/api/ps`, `/api/show`. LM Studio: `/api/v1/models`. Both report a window only for a loaded model, so `ready()` loads it first. The listed maximum is never used.
- Refused with a fixed sentence (`LOCAL_TEXT`): a cloud model (`remote_model`, `remote_host`, a `cloud` tag), a name Claude Code reads as its own (`looksLikeClaude`), a missing model, an unknown window.
- Windows: under 8,000 no chat; under 32,000 no `core` tools; under 64,000 a note.

- **The fork's Ollama engine is folded into Local.** It ran Ollama's `/api/chat` with its own file and shell tool loop, could join rooms and be the Live Voice brain, and its chats were not private. It is gone: `parseProvider('ollama')` returns `'local'`, so an old `provider: ollama` file runs as a Local agent (set a `model:` it has installed) and never falls back to Claude, and a stored Live Voice `brainEngine: 'ollama'` reads as Claude with the default model (`storedBrainEngine`, `shared/src/liveVoice.ts`). What the Local engine lacks for this the fork does not add back: rooms and the voice brain would send the chat to Claude.
- **Ollama management** lives on the same page, below the model server (`OllamaRuntimeSection.tsx`, the fork's old Settings › Local AI): Ollama's status, start and stop, its URL, installed models (unload), recommended models and Pull, and the offline speech runtime. It calls the `liveVoice:*` runtime RPCs (`checkRuntime`, `startOllama`, `stopOllama`, `pullOllamaModel`, `unloadOllamaModel`) on the Live Voice settings' `ollamaUrl`. Voice dictation's clean-up still calls Ollama directly (`core/voice/localVoice.ts`, its model list from `agents:ollamaInfo`); none of this runs an agent.

## The run

`localEngine.ts` drives `claudeRunner` with its own arguments and environment (`localArgs.ts`):

- `--setting-sources ""`, `--strict-mcp-config`, `--agents <file>` and `--tools` keep the user's hooks, plugins, MCP servers, `CLAUDE.md` and web tools out. `localFlags.ts` asks `claude --help` for these flags once per binary. If one is missing the run is refused; it never falls back to a normal Claude run.
- Every inherited `ANTHROPIC_*` and `CLAUDE_CODE_*` variable is dropped. The relay's address and secret are set in the process environment **and** in `--settings`: `env` in the user's own `settings.json` beats the process environment, and that leak was reproduced.
- `settings.json` and `agents.json` live in a `zumibot-local-*` temp folder, 0600, removed when the run ends.
- Only **Ask permissions** is offered. The cost the CLI reports is dropped; the tokens stay.
- Its own error text is never shown, since a server error could quote the chat.

**The relay (`localRelay.ts`).** One small server per run, on `127.0.0.1` with a random port and secret:

- The CLI puts `role: "system"` entries inside `messages`. LM Studio's templates fail on them and the CLI retries without a word. The relay answers `400 messages.N: Unexpected role "system"`, and the CLI resends that text as user messages.
- It keeps the model server's token from the CLI, follows no redirect, and turns a `5xx` into a `400` so the CLI stops retrying.
- It uses only `node:` imports and syntax Node can strip, because the probe runs the `.ts` file as it is.

**Only the user starts a Local agent's chats.** `isUserOnlyAgent` (`shared/src/engine.ts`) covers remote and Local agents. Voice requests, agent and peer asks and Jev's suggestion leave both out. Routines, workflow steps, Zumi Bot's picks, guest invites, channels, website embeds, rooms, Night Shift (`openGivableAgents`), night attempts and Autopilot refuse a Local agent on the server too, whatever the page offers. ZumiBot's to-do tools are given only in a card's own chat, so `/todo` is refused elsewhere.

## Private chats

`ChatMeta.private` is stored before a Local agent's first turn. It is copied to forks, merged by sync from either side and never cleared (`chatStore.ts`). It belongs to the chat, not the agent:

- `privateRefusal` stops the chat on any other engine, so moving the agent to Claude can't expose old text.
- A Claude chat whose agent becomes Local is private from then on. Its earlier text has already been sent.

**Three guards**, from the outside in:

1. The feature checks `chatSource(meta)`. A chat that was deleted meanwhile counts as private.
2. `runJsonCall`, the shared helper call, has a required `source`. For `'private'` it returns `null` and starts nothing. Being required, typecheck finds each new caller.
3. `claudeRunner` refuses a private chat's run unless it is the Local engine's. The SDK adapter and `sideRun.ts` do the same.

**A new reader of stored chats needs a decision.** `backend/tests/core/privateReaders.test.ts` lists every file that reads chat items, as `local-only`, `own-chat` or `skips-private` with the test that proves it. It fails on a file with no entry.

| Feature | In a private chat |
| --- | --- |
| Title | First words of the first message; Rename with AI is hidden and does nothing |
| Reply suggestions, acknowledgements, catch-up, rewrite, diff tour, `/btw` | Off |
| Coach, autoskill, twin, remembered threads, recall | Skip the chat |
| `#` references, Zumi Bot's chat tools, channels, website, peers, teleport | Left out or refused |
| Voice input and read-aloud | Hidden and refused; the clip names its chat in `X-ZumiBot-Voice-Chat`, and one that names none is refused |
| Jev's approval-risk hint | Off |
| Notifications | The agent's name, never the title; a reminder says "Open ZumiBot to read it" |
| Pull requests, invites, share pages | Refused, each with its sentence |
| Search, export, archive, backup | As in any chat: they stay on the server |

The page hides what the server would refuse: `privateControls` (`state/localModels.ts`).

**Cards.** The chat behind a card is private; the card is on the shared board, where other agents can read its title, notes and comments. The card says so (`LOCAL_TEXT.board`). An agent set to Chat only can't be given one (`chatOnly`, `givable.ts`). Comment routing, comment asks and AI review are off for these cards.

## Tests

- `npm run e2e:local` (`e2e/localModels.e2e.mjs`, also in `npm run e2e`) is the leak test. The real CLI runs against a stand-in Ollama while every other setting points at a stand-in hosted provider, which must get nothing. A normal Claude chat at the end proves the trap works. It uses no quota. `SHOTS=<dir>` saves screenshots.
- `npm run probe:local -- --url http://127.0.0.1:11434 --model <id>` checks a real server through the relay (`--direct true` skips it): reply, resume, approve, deny, Stop, Compact, thinking. Run it after an update of Claude Code, Ollama or LM Studio.

## Honest limits

- An approved shell command can still use the network.
- Chats are plain files on disk, which another agent with file access here can read.
- ZumiBot can't tell when a local server passes requests on, as LM Studio's LM Link can.
- The server still needs a Claude login for setup and its other agents.

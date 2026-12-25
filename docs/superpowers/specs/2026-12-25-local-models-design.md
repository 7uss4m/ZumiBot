# Local models: design

Status: approved and built 2026-12-25. How it works now: `docs/architecture/local-models.md`. Plan: `docs/superpowers/plans/2026-12-25-local-models.md`.

## Intent

Let an agent run on a model served by Ollama or LM Studio on the same machine as the ZumiBot server: private, offline, and with no token bill. It should attract self-hosters. Small models are weak at long tool work, so the first version covers single chats and simple cards.

**The promise:** ZumiBot never sends the text of a local chat to Claude or any other hosted model. Every choice below serves that sentence.

## Goals

- Pick **Local** as an agent's engine, pick a model, and chat.
- Give a Local agent a simple card: read, edit and run commands, with the usual approval cards.
- Keep the promise in ZumiBot's helpers too, and block anything unhandled instead of sending it.
- Say clearly when the server is not running, the model is missing, or its context is too small.

## Non-goals for this version

- Running ZumiBot with no Claude login. The server still needs one for setup and for other agents.
- Rooms, council, routines, workflows, autopilot, night shift, dispatch, side questions, channels, invites, website embed, teleport and peer asks with a Local agent.
- Downloading, starting or tuning models. The user does that in Ollama or LM Studio.
- A model server on another machine.

## What would make this a failure

- A local chat's text reaching a hosted model through a title, a suggestion or a setting nobody thought of.
- A first try that looks broken because the model's context is 4k and nothing said so.

## Approaches considered

| Approach | For | Against |
|---|---|---|
| **Claude CLI as a new Local engine (picked by the user)** | Reuses approvals, sessions, Stop, edits and the stream parser | Depends on Claude Code continuing to work with other servers |
| opencode over the existing ACP engine | Least code | Another program to install and configure; ACP agents have fewer features here |
| ZumiBot's own model loop | Smallest prompts, no CLI | Rebuilds tools, approvals, compaction and safety checks |

Local is a separate engine, not a model choice on a Claude agent. Exhaustive `switch (engine)` checks then make typecheck flag those places until each decides what Local does.

## What was measured

Claude Code 2.1.353 against a stand-in Messages server on this machine, one text-only turn each. A real 4B model has since passed on both servers: `docs/superpowers/verification/2026-12-25-local-models.md`.

| Run | Request size |
|---|---|
| Agent file, default tools | 40.7 KB |
| Inline agent, six core tools | 13.5 KB |
| Inline agent, no tools | 1.8 KB |

- The CLI ran with no Claude login.
- **A leak was reproduced.** With a clean environment, `env.ANTHROPIC_BASE_URL` in the user's `settings.json` beat the variable the process was started with, and the request went to the other address.
- Two fixes each worked: the address in `--settings`, and `--setting-sources ""`. The design uses both.
- With `--setting-sources` leaving out `user`, `--agent <name>` no longer finds the agent file, so the agent must be passed with `--agents`.
- The CLI assumes a 1M window for a model it does not know, and asked for 32,000 output tokens.
- With a custom agent prompt, the CLI still adds "You are a Claude agent, built on Anthropic's Claude Agent SDK."

From the vendors' docs: Ollama defaults to a 4k context under 24 GiB of VRAM and advises at least 64k for agents. LM Studio advises more than about 25k for Claude Code. Ollama also offers cloud models through the same local address.

## Design

### Settings and agent file

**Settings › Local models** holds one server address, with presets for Ollama (`http://127.0.0.1:11434`) and LM Studio (`http://127.0.0.1:1234`), an optional token, and **Test**. The token is write-only in the UI, and never appears in logs, URLs or errors.

The address must be `http:` on a loopback literal or `localhost`, checked on save and again before each run. No redirects are followed by ZumiBot's own calls.

The agent file gets `provider: local` and a required `model:`. A ZumiBot-only key, `localTools: none | core`, picks the tools; absent means `none`. Agent Studio shows these as **Chat only** and **Chat and simple cards**.

```
Engine   [ Local            v ]
Model    [ qwen3.5          v ]   context 32k
Tools    ( ) Chat only
         (o) Chat and simple cards
Private: ZumiBot does not send this agent's chats to hosted models.
```

### The run

A `localEngine` adapter in `core/engines/` drives the existing `claudeRunner`. Each run:

- Passes the agent's description and body through a private `--agents` file, with `--agent <name>` and `--model <id>`.
- Uses `--setting-sources ""` and `--strict-mcp-config`, so the user's hooks, plugins, MCP servers and `CLAUDE.md` files stay out.
- Uses `--tools ""` for `none`, or `Read,Edit,Write,Bash,Glob,Grep` for `core`. Web tools are never included.
- Starts its own relay (below), and sets the relay's address and secret in both the process environment and `--settings`. The settings file is private to the run and removed after it, so the secret is not in the argument list.
- Raises the CLI's waiting limits to 30 minutes, because a CPU can take over 10 minutes to read a full 32k window.
- Removes inherited `ANTHROPIC_*`, `CLAUDE_CODE_OAUTH_TOKEN` and `CLAUDE_CODE_USE_*` variables first, so no real Claude key reaches the local server and no other provider is chosen.
- Sets `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` and `CLAUDE_CODE_ATTRIBUTION_HEADER=0`.
- Pins the Haiku alias and subagent model to the local model.
- Sets `CLAUDE_CODE_MAX_CONTEXT_TOKENS` to the real window, and `CLAUDE_CODE_MAX_OUTPUT_TOKENS` to the smaller of 8,192 and a quarter of it.
- Keeps ZumiBot's vault guard and pause hook, which already travel in `--settings`.
- Adds one line to the prompt naming the actual model.

**The relay.** A small server inside ZumiBot, on `127.0.0.1` with a random port and secret, lives as long as one run. It passes the CLI's requests to the model server. The user chose it after the real-model check, for one reason: the CLI puts `role: "system"` entries among a chat's messages, and LM Studio failed on them with no visible error. The relay refuses such a request in the words the CLI already recovers from, and the CLI resends the text as normal messages. It also:

- Keeps the model server's token, so the CLI never has it.
- Refuses redirects, so a model server cannot send a chat elsewhere through one.
- Turns a server error into one the CLI does not retry, so the chat shows a message and does not hang.

Both servers use it, so there is one path to test. The alternative, telling the CLI the model is an older Claude, was turned down: automatic compaction would not follow the real window.

If the CLI lacks a needed flag, the run is refused. It never falls back to a normal Claude run.

Only **Ask permissions** is offered. Auto mode relies on a model to judge safety, which a small model should not do. Remembered approvals work as they do for Claude agents.

### What a Local agent can do

| On | Off in this version |
|---|---|
| Pause, Stop, Edit, Resend, Fork, Compact, mid-turn messages, file changes, model picker | Rooms, side questions, plan and question cards, dispatch, memory, keep-warm |
| To-do tools, only in a card's chat | Vault keys, desktop, browser, processes, ask, recall, mini-apps |
| | Spend caps and cost figures, sandbox and container |

`bridges` is one flag today, so the builder adds a per-engine list of which bridges a run gets. The cost the CLI reports for an unknown model is discarded.

### Private chats

`ChatMeta` gets `private?: true`. It is stored before a Local agent's first turn starts, copied to forks and never cleared. It belongs to the chat, so changing the agent's engine later cannot expose old text.

- A private chat runs only on Local. If its agent moves to another engine, sending is refused: "This chat is private to your local model. Start a new chat to use another engine."
- An existing Claude chat whose agent becomes Local turns private from then on. Its earlier text has already been sent.
- **Continue on…** is not offered in either direction.

**The guard.** `runJsonCall` is the shared way helpers call Claude. It gets a required argument saying whether the text comes from a private chat, and returns `null` without starting a process when it does. Being required, typecheck finds every caller. The other places that start Claude are `roomSummary.ts`, `workflows/bareCalls.ts` and `claudeRunner.ts` (chat turns, and side runs through `btw/sideRun.ts`). The first two get the same check. `claudeRunner` refuses a private chat's run unless it carries the Local engine's configuration.

| Feature | In a private chat |
|---|---|
| Chat title | First words of the first message; Rename with AI hidden |
| Reply suggestions, acknowledgements, catch-up, message rewrite, diff tour | Off |
| Coach, autoskill, twin, remembered threads | Skip the chat |
| Recall and `#` references from other agents | The chat is left out, checked on the server |
| Zumi Bot's tools that read chats | The chat is left out |
| Voice input and read-aloud through a hosted service | Hidden and refused |
| Jev's approval-risk guess (sends the tool call to OpenRouter) | Off; found while planning |
| Notifications | The agent's name and "<agent> replied", never the chat's title. A reminder says "Open ZumiBot to read it" |
| Pull requests from the chat, guest invites, public share pages | Refused, each with its own sentence |
| Search, export, archive | Work as now; they stay on the server |

About 50 backend files touch stored chat items today. The builder lists the readers and records each decision in the architecture doc. A reader with no decision leaves private chats out.

**Cards.** The chat behind a card is private, but the card itself is on the shared board, where Claude agents can read it. The card says so when a Local agent is assigned. Comment routing and AI review are off for these cards.

### Context and errors

Before a run, ZumiBot asks the server for the model list and the window in use, with a short timeout.

- **Under 8k:** refused, with how to raise it.
- **8k to 32k:** chat works; `core` tools are refused with the same help.
- **32k or more:** both work. Under 64k, Agent Studio notes that long cards may struggle.
- **Unknown:** the user enters the window in Agent Studio (`localContext:`). It is never guessed.

| Problem | Message |
|---|---|
| Server not answering | "Can't reach your local model server. Start Ollama or LM Studio, then try again." |
| Model missing | "This model isn't installed on your local server. Pick another in Agent Studio." |
| Cloud model | "This model runs in the cloud, so it can't be used by a Local agent." |
| Name the CLI reads as a Claude model | "Rename this model on your server: Claude Code would mistake it for a Claude model." |

First replies can be slow while a model loads and reads its prompt, so the chat shows "The model is reading. This can take a few minutes…" until the first output.

## Order of work

1. **Real-model check, before product code.** On Ollama and LM Studio: a reply, a resumed chat, an approved edit, Stop, Compact, and the CLI's thinking settings. Also confirm how each server reports its window and Ollama's cloud models. Installing either needs the user's OK. If approvals or resume fail, stop and return to the approaches.
2. **Private chats:** the mark, the guard and every reader. This lands before any Local run is possible.
3. **The engine:** settings, adapter, errors, and chat with no tools.
4. **Simple cards:** core tools and to-dos.
5. **Docs:** a new `docs/architecture/local-models.md`, its pointer in `CLAUDE.md`, the user docs and changelog.

## Tests

- **Leak test, the one that matters most.** Two stand-in servers: one local, one posing as a hosted service. The user's settings point at the second. A chat, title, suggestion, Compact, fork and card all run, and the second server must receive nothing.
- Helpers: a private chat starts no process, checked for every `runJsonCall` caller.
- Marking: stored before the first run, copied by forks, kept after an engine change or restart.
- Address checks, window limits, cloud models and missing CLI flags.
- A real-model probe script, run by hand after Claude Code, Ollama or LM Studio updates.

## Honest limits

- The promise covers what ZumiBot sends. With `core` tools, an approved shell command can still use the network.
- Chats are plain files on disk. Another agent with file access on this machine could read them.
- ZumiBot can't always tell whether a local server passes requests on. LM Studio's LM Link can serve a model from another device.
- Offline, local chats work, but the rest of ZumiBot still expects Claude.

## Calls made here, not by the user

1. Loopback addresses only, because "never leave the machine" rules out a model server elsewhere on the network.
2. One model server at a time.
3. Privacy belongs to the chat forever, not to the agent's current engine.
4. Helpers are off, not run on the local model. A small model shared with the chat would slow both.
5. The 8k and 32k limits are starting points, to be adjusted after the real-model check.
6. Chat only is the default.
7. Ollama goes through the relay too, although it worked without it.

# Agent packs — design

Date: 2026-11-28. Status: design, approved approach, not built.

## Intent

Let people share a working agent with other people as **one file**: the agent, its `/commands`, its setup (own MCP
servers, hooks, plugin and skill switches, model, icon), the user skills it relies on, and the workflows and routines
that use it. Whoever imports it sees a **review screen** listing every tool, hook, MCP server, skill and pre-allowed
call before anything is written or started.

Why: sharing is the growth path. A later gallery on zumibot.run (separate project, see Non-goals) will list packs so
new users find ready-made agents. Because packs come from strangers, the import review is the security gate, and the
export must never leak the exporter's secrets or machine details.

## Goals

- Export one agent (the **main** agent) as a `.zumipack` file from Agent Studio.
- The pack carries everything needed to run after import: the main agent, every other agent its chosen workflows and
  routines name, the skills the exporter ticks, and the chosen workflows and routines (plus any sub-workflow they call).
- Import from the sidebar (menu item or drop) opens a review that shows exact commands, needed keys, name clashes and
  folders to pick. Nothing touches disk or starts until **Install**.
- Install is all-or-nothing: a failure part-way undoes what it wrote.
- Imported automation lands safe: workflows and routines off, step rules unticked, ACP/AG-UI launches unconfirmed.

## Non-goals (this project)

- The zumibot.run gallery, `zumibot://import?url=` links, desktop file association (double-click a `.zumipack`).
  The format is shaped for them (see Gallery fit), but they are a later project.
- Importing from a URL or a git folder.
- Signing packs or verifying an author.
- Updating an already-imported pack in place: every import is a fresh copy (clashes get renamed).
- Installing Claude Code plugins a pack's agent switches on (listed as information only).
- Project-scope skills (`<folder>/.claude/skills`): only user skills (`~/.claude/skills`) are exported.
- Codex skills or Codex config.

## Anti-goals (a failure even if it works)

- Any secret of the exporter's in the file: Vault values, plain env/header values, webhook secrets. The full home path
  (it names the OS user) is stripped from every folder field automatically, and anywhere else it appears is flagged to
  the exporter before download (see Export, step 5).
- Any hook, MCP server or ACP launch from a pack running before the user pressed Install, including through the
  Agent Studio loadout probe (which starts an agent's own servers and runs its hooks).
- A pack granting itself permission: step rules on by default, approvals or CLI allow rules carried over, isolation
  loosened, a launch confirmed on import.
- A crafted zip writing outside its target (zip-slip), filling the disk (zip bomb) or replacing the user's files
  without a tick.

## Approaches considered

| | Approach | Trade-offs |
|---|---|---|
| A | One JSON file, binaries base64 | No dependency, readable on GitHub; +33% on binaries, big skills don't fit. |
| **B (picked)** | **Zip archive (`.zumipack`) with `manifest.json` and real folders** | Binary and big skills fit natively; anyone can unzip and inspect with ordinary tools. Costs one dependency and zip-slip/bomb guards. Opaque in a pull request, fixed by the gallery storing packs unzipped. |
| C | Git folder imported by URL | Best for a gallery, but not one file, adds a server-side fetch (SSRF surface), breaks offline sharing. Possible later gallery feature on top of B. |

The user picked B after the gallery-readability objection was answered (gallery stores folders, the site build zips).

## Decided with the user

1. Pack = agent file + skills the exporter ticks + chosen workflows and routines. **No** approvals, CLI allow rules,
   isolation settings, Vault values, memory files, usage or chats.
2. Workflows/routines that name other agents **pull those agents in** (team packs).
3. Zip format. (Approved with `fflate`; changed at planning to Node's built-in `zlib` plus a small hand-written zip
   container, no new dependency: `fflate` exposes no entry attributes, needed to refuse symlinks, and its in-memory
   unzip grows past a lying size; `zlib.inflateRawSync` caps output with `maxOutputLength`.)
4. Import review as sketched (below), with per-item ticks, renames on clash, Vault key picks, folder picks.
5. Workflows and routines land off; step rules land unticked; an ACP launch still needs its usual confirm.
6. Packs first; gallery later.

## The file

`<pack-name>.zumipack`, a zip (deflate). Media type `application/zip` on the wire.

```
manifest.json
agents/<name>.md
skills/<skill-name>/SKILL.md
skills/<skill-name>/<any relative path, depth ≤ 4>
workflows/<pack-id>.json
routines/<pack-id>.json
```

`manifest.json` (all paths relative, forward slashes):

```json
{
  "format": "zumibot-pack",
  "version": 1,
  "name": "dev-team",
  "description": "Reviewer, coder and tester with a PR review workflow",
  "createdWith": "0.1.4",
  "createdAt": "2026-11-28T10:00:00Z",
  "main": "reviewer",
  "agents": [{ "name": "reviewer", "file": "agents/reviewer.md" }],
  "skills": [{ "name": "pr-review", "dir": "skills/pr-review", "files": ["SKILL.md", "scripts/check.sh"], "exec": ["scripts/check.sh"] }],
  "workflows": [{ "id": "wf1", "file": "workflows/wf1.json" }],
  "routines": [{ "id": "rt1", "file": "routines/rt1.json" }],
  "folders": [{ "id": "f1", "hint": "my-repo" }],
  "keys": [{ "env": "GITHUB_TOKEN", "agents": ["reviewer"] }],
  "httpKeys": [{ "id": "k1", "label": "GITHUB_TOKEN" }],
  "chats": [{ "id": "c1", "label": "Team standup room" }],
  "emailAccounts": [{ "id": "e1", "label": "work inbox" }]
}
```

- `version` is the format's major. An importer refuses a higher one ("Made by a newer ZumiBot. Update first.").
  Unknown extra keys are ignored, so additions stay version 1.
- Workflow and routine JSON are the stored shapes with ids, timestamps, `nextRunAt`, `enabled` and run data removed,
  and every machine-only value replaced by a **placeholder** naming a manifest entry:
  - folders (`cwd` of Agent/For each/Room steps, a file trigger's `path`, a routine target's `cwd`) → `{{pack:folder:f1}}`;
    the manifest keeps only the **last path segment** as `hint`, never the full path; the home folder itself (or
    anything above it) gets the hint `home`, never the user name.
  - event trigger filters (`reply`, `todo`, `inbox`, `file`, `email`): a filter on `agent` is an agent reference
    (pulled into the pack, renamed on a clash like any other); filters on `chat.id`, `chat.folder` or `workflow.id` are
    **dropped** on export and listed in the manifest's `droppedFilters` (`[{workflow, field}]`), so the review says
    "filter on chat dropped, set it again" (the workflow lands off, so a broader trigger never fires unseen).
  - an HTTP step's `key` (a Vault item id) → `{{pack:httpKey:k1}}`, label = the key's env name.
  - a Chat step's `chat` or a routine's `chat` target → `{{pack:chat:c1}}`, label = the chat's title.
  - an email trigger's `account` (a Vault login id) → `{{pack:email:e1}}`, label = the login's name.
  - a Sub-workflow step's `workflow` → the child's pack id (the child is always in the pack).
  - step and edge ids stay (they only need to be unique inside a workflow).
- Dropped on export: webhook `sample` (it may hold private payloads), Room steps' `section`, routine `section`,
  `restoredFrom`/history, the webhook secret (it lives in `*-hooks.json` and is never read).
- A Room step built from a **template room** (`room` = a chat id) is converted on export to the members form
  (`members`, `role`, `cwd` read from that room), since the room itself cannot travel. If the room is gone, the
  workflow cannot be exported and the dialog says why.

## Export

**Entry:** Agent Studio → More (⋯) → **Export pack…** (not offered for Zumi Bot or an unsaved agent; for an agent
with unsaved edits the dialog says the saved file is what goes out).

**Dialog** (`AgentPackExport.tsx`, pure rules in `state/agentPack*.ts`):
- Pack name (default the agent's name, must pass `NAME_PATTERN`) and an optional description (≤ 300 chars).
- **Skills**: the user's skills (`listSkillDirs` of `~/.claude/skills`), none ticked by default. A symlinked or
  unreadable skill shows greyed with the reason.
- **Workflows** and **Routines** that name the main agent (Agent, For each, Room members or template room; routine
  target agent or members), none ticked by default. Ticking one shows what it pulls in ("Also adds: coder, tester,
  sub-workflow 'Notify team'"), read-only.
- **What you are sharing**: the same list the importer will see (agents, their tools, hooks and MCP servers with exact
  commands and args, step rules), so the exporter spots a token pasted into a command.
- **Download** builds the zip on the server and saves it through a blob (the shell shows its save dialog), like chat
  export.

**Server:** `packs:exportPlan(agent)` returns the candidates (skills, workflows, routines, and for each what it pulls
in). `GET /api/packs/export?…` (behind the gate, GET only, `no-store`, attachment name from the pack name) builds and
streams the zip. Building (`core/packs/exportPack.ts`):
1. Collect the closure: chosen workflows → their sub-workflows (transitively) → all agents named by any collected
   workflow or routine → plus the main agent. Zumi Bot can never be in it (a workflow naming it cannot be exported).
2. Agent files are read as stored text. In `mcpServers`, every `env` and `headers` value is kept only when, after
   removing its `${vault:NAME}` references (`VAULT_REF_PATTERN`), what is left is empty or just an auth scheme word
   and spaces (`Bearer`, `Token`, `Basic`, `Bot`, case-insensitive), so `Bearer ${vault:GITHUB_TOKEN}` survives;
   anything else becomes `""` (shape-aware edit of the YAML; key order and comments kept where the YAML library
   allows). If the agent's `mcpServers` or `hooks` is a shape the export cannot walk safely, the export refuses with a
   sentence pointing to Agent Studio, rather than shipping an unscrubbed file.
3. Workflow HTTP steps get the same rule on headers whose name looks like a credential (`authorization`, `cookie`,
   `proxy-authorization`, or containing `token`, `key`, `secret`, `password`, `auth`, case-insensitive): kept when
   only templates (`{{…}}`) plus a scheme word remain, else blanked. Other headers, the URL and the body ship as they
   are and are shown in the sharing list.
4. **Secret belt:** before zipping, every file's text is checked for any literal Vault secret value (API key values,
   passwords ≥ 6 chars, card numbers) the user holds. A hit refuses the export naming the pack file it is in (never
   the value or the item).
5. **Home path scan:** every file's text is searched for the exporter's home path (as written, `~`-free) and OS user
   name as a path segment. Hits do not block; the dialog lists them ("Your home folder appears in: reviewer · hook
   command; skill pr-review · scripts/check.sh") above Download so the exporter can fix them first. Not rewritten,
   since `~` does not expand in MCP args run without a shell.
6. Placeholders replace machine values (see The file). `keys` lists, names only, per agent: every `${vault:NAME}`
   reference (from `mcpServers`), an AG-UI `agui.authKey`, an ACP `acp.authEnv`, and the env names of the Vault API
   keys granted to the agent (Bash, hooks and skills may read them as plain env). The export dialog shows that list
   ("Key names the importer will be asked for") with a tick per granted-only name, on by default, so the exporter can
   leave a name out.

## Import

**Entry:** sidebar's New menu (`new-agent`) → **Import agent pack…** (file input, `.zumipack`), or dropping a
`.zumipack` onto the agents list. Both upload and open the review.

**Upload and stage:** `POST /api/packs/stage` (behind the gate, raw body, cap 25 MB compressed) reads the zip **in
memory**, validates it (Zip safety below), parses the manifest and every file, and keeps the parsed pack in memory
under a random token for 30 minutes (at most 3 staged packs; a server restart drops them). It returns the token and
the **review model**. Nothing is written to disk.

**Review model** (pure, `shared/src/agentPack.ts` + `reviewOf(pack, local)`; `local` = existing agent names, skill
names, the user's API keys with env names and `workflows` flag, Vault logins, folders don't need lookup):
- Per agent: name, engine, model, description, `tools:` list (or "all tools"), commands (name + description),
  own MCP servers with exact command/args/url and env **names** (blank values flagged "needs a value, set it in Agent
  Studio after install"), hooks with event, matcher and exact command, plugin switches ("uses plugin X, not installed
  here" when absent), skill switches, an ACP launch (command and args) or AG-UI endpoint, `memory:` and computer use.
  Name clash (or `zumi-bot`, or any name a built-in reserves) → a rename field, pre-filled `<name>-2`.
- Per skill: name, description, file list with sizes, executable files marked. Clash with a user skill → unticked
  **Replace mine** (on = the old folder goes to the Trash; off = the pack's skill is skipped). The section says
  skills install into `~/.claude/skills`, so **every agent and terminal `claude` will load them** (decided with the
  user: no per-agent fencing; Claude Code has no per-agent "on" override, and switching them off in every other agent
  file would rewrite the user's own agents).
- Per workflow/routine: name, trigger kind (a webhook says a new secret is made; a schedule shows the schedule), steps
  in brief, and the agents it names (post-rename). Step rules listed in red, each its own **unticked** box. An HTTP
  step's `allowLocalNetwork` is likewise its own **unticked** box ("may reach this machine and your network");
  unticked removes the opt-in, so the step reaches public addresses only. Dropped event filters are listed.
- **Folders:** one row per manifest folder ("Folder used as `my-repo`" → [Pick…]). Required for any ticked workflow or
  routine that uses it; until picked, Install is disabled with the reason.
- **Keys:** one row per needed env name. A picker of the user's API keys, default **none**. Picking one grants it to
  every agent that needs it, and when its env name differs, the agent files' `${vault:OLD}` references are rewritten to
  the picked key's env name. None picked = the server that needs it is skipped at run time, as today.
- **HTTP keys / chats / email accounts:** a picker each (API keys with `workflows: true`; the user's chats and rooms;
  Vault logins), default none. None picked leaves the field empty, and the workflow's existing problems check keeps it
  from running until fixed in the editor.
- A banner at the top: "Hooks, MCP servers and skills run commands on this machine. Only install packs you trust."

Sketch (approved):

```
┌ Import "dev-team" pack ──────────────────────────────┐
│ ⚠ Hooks and MCP servers run commands on this machine │
│ ▸ reviewer (main)        model sonnet · 3 commands   │
│   Tools: Read, Grep, Bash, WebFetch                  │
│   [✓] Hook PreToolUse(Bash): ./lint.sh               │
│   [✓] MCP server github: npx @mcp/github             │
│       needs Vault key GITHUB_TOKEN  [pick key ▾]     │
│ ▸ coder        name taken → [coder-2      ]          │
│ Skills  [✓] pr-review (4 files)  ⚠ replaces yours    │
│ Workflows [✓] Review PR · folder [pick… ]  lands off │
│   [ ] Step rule: Bash "npm test" (runs w/o card)     │
│                              [Cancel]  [Install]     │
└──────────────────────────────────────────────────────┘
```

Unticking a hook or MCP server removes it from that agent's file on install. Unticking an agent that a ticked
workflow or routine needs unticks those too (and says so). Unticking a skill or workflow just skips it.

**Install** (`packs:install(token, choices)`, `core/packs/installPack.ts`):
1. Re-validate choices against the staged pack and current state (a name taken since the review → refuse with the
   name, nothing written). Every renamed name must pass `NAME_PATTERN` and be free.
2. Build final texts in memory: apply renames everywhere (agent `name:`, workflow/routine agent fields, Room members,
   step-rule `agent`, command picks), drop unticked hooks/servers, rewrite key references, fill placeholders.
3. Validate workflows and routines through the same input parsers a client save uses (`parseWorkflowInput`,
   `parseRoutineInput`), with `enabled: false` and `id: null`. Any refusal stops the install before writing.
4. Write in order: skills (new folders; Replace moves the old one to the Trash first) → agents (through
   `AgentStore.save(null, text)`, **not** the `agents:save` RPC, so no ACP/AG-UI launch trust is recorded) → key
   grants → workflows, children first, sub-workflow ids remapped → routines. Webhook triggers get fresh secrets the
   normal way.
5. On any failure: undo in reverse (created workflows/routines removed, written agents and skill folders moved to the
   Trash, a replaced skill restored from the Trash if possible, grants removed) and return a fixed sentence.
6. Drop the staged pack. Return what was installed; the UI opens the main agent in Agent Studio.

The ACP `refusedArg`, daily-cap and AG-UI URL checks the `agents:save` handler makes before writing are run in step 1
for each agent too (an agent failing one shows in the review as not installable, unticked).

Opening Agent Studio afterwards probes the loadout and so starts the agent's servers and hooks; that is after the
user's Install, which is the consent.

## Zip safety

Implemented once in `core/packs/zipFormat.ts` over `node:zlib` (`inflateRawSync` with `maxOutputLength`,
`deflateRawSync`) and a hand-written reader of the end-of-central-directory and central directory records (stored
and deflate only; ZIP64, encryption, multi-disk and data descriptors refused):
- Never extract by entry path. Entries are read into memory and looked up by the manifest's paths.
- Every entry name must be relative, forward-slash, no `..` segment, no leading `/`, no drive letter, no NUL or
  control characters, ≤ 200 chars, depth ≤ 6, and match `^(manifest\.json|agents/[^/]+\.md|skills/…|workflows/[^/]+\.json|routines/[^/]+\.json)$`.
  Duplicate names (also case-insensitively), directory-only oddities and entries marked as symlinks (external
  attributes) are refused.
- Entries the manifest does not list are refused (no hidden payloads).
- Caps: 1 000 entries, 10 MB per file, 50 MB total uncompressed, checked against the declared sizes before inflating
  and against actual bytes while inflating (a lying header still stops). Compression ratio above 200:1 on any entry is
  refused.
- Text files must be valid UTF-8. Agent files ≤ the agent store's own size limit; skills obey `skillFiles.ts` limits
  (200 files, depth 4, `SKILL.md` ≤ 1 MB).
- Written skill files get mode 0644, or 0755 when listed in `exec`; never any other bit.
- Errors are fixed sentences (`PACK_TEXT`), never a path from the zip or a value.

## Where things live

- `zumi-bot-server/shared/src/agentPack.ts` — manifest types, `PACK_TEXT`, placeholder helpers, manifest parse and
  validate, `reviewOf`, rename application (pure, unit-tested).
- `zumi-bot-server/backend/src/core/packs/` — `zipFormat.ts`, `exportPack.ts`, `installPack.ts`,
  `stagedPacks.ts`, plus a `CLAUDE.md` pointer.
- `http/server.ts` — `GET /api/packs/export`, `POST /api/packs/stage`.
- RPCs: `packs:exportPlan`, `packs:install`, `packs:discard` (three-place rule: `ZumiBotApi`, `rpc/handlers.ts`,
  `net/api.ts`).
- Frontend: `AgentPackExport.tsx`, `AgentPackImport.tsx`, pure `state/agentPackExport.ts`, `state/agentPackImport.ts`,
  `net/agentPacks.ts`.
- Docs: new `docs/architecture/agent-packs.md` with an index line in `CLAUDE.md` (stay under 16 KB), a user page in
  `zumi-bot-docs`, CHANGELOG entry.
- No new dependency: zip via `node:zlib` and `core/packs/zipFormat.ts` (own CRC-32 table, since `zlib.crc32` needs
  Node 22.2 and engines allow 22.0).

## Gallery fit (for the later project)

- A pack unzipped is a plain folder whose layout equals the zip's, so the gallery repo can hold folders (reviewable in
  a pull request) and the site build zips each one.
- `name`, `description`, `main` and the agents' icon/color give a gallery card without opening files.
- `shared/src/agentPack.ts` is pure, so the site can reuse `reviewOf` to render a pack page that shows the same hooks
  and servers the importer will see.

## Testing

- Shared: manifest parse (good, newer version, missing files, extra keys), placeholder round trip, `reviewOf` (clash,
  reserved names, step rules unticked, keys), rename application across workflows/routines/rules/commands.
- Backend: zip guards with crafted archives (`..`, absolute, backslash, symlink attr, duplicates incl. case, unlisted
  entry, oversize declared and lying sizes, high ratio, bad UTF-8); export scrubs plain env/header values, keeps vault
  refs, strips full paths, refuses on a Vault secret hit, converts a template-room step, refuses a workflow naming Zumi
  Bot; install writes in order, lands off, records no launch trust, and rolls back on an injected failure at each step;
  HTTP routes behind the gate with size cap.
- E2E: one round trip (export an agent with a skill and a workflow, import on a fresh data dir with a clash, check the
  files and that the workflow is off).

## Calls made after the builder check (author's, not the user's)

1. Home path outside folder fields: flagged in the export dialog, not refused or rewritten.
2. HTTP step headers that look like credentials are blanked unless they hold only templates; URL and body ship and
   are shown.
3. A Vault reference inside a longer env/header value is kept when the rest is only an auth scheme word.
4. Event trigger filters: `agent` filters are agent references; chat, folder and workflow-id filters are dropped and
   listed.
5. `keys` also lists `acp.authEnv` and the agent's granted key names (exporter can untick granted-only names).
6. `allowLocalNetwork` lands unticked, like step rules.

## Left to the builder

- Exact UI layout and wording beyond the sketch, following Agent Studio and the existing dialogs.
- YAML editing technique for scrubbing `mcpServers` while keeping comments.
- Whether staging uses `unzipSync` or streaming `Unzip`, as long as the caps hold during inflation.
- History entries for imported workflows/routines (a note such as "Imported from pack dev-team" is welcome).
- Pack name in the download file name, sanitised like `exportFileName`.
- How the drop target highlights on the agents list.

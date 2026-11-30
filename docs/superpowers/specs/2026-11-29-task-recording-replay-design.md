# Teach by demo: record a browser task, replay it as a workflow step — design

Date: 2026-11-29
Status: draft for the user's review.

## Intent

Let a user automate a website task without writing code. They do the task once by hand in an agent's browser (the in-app
viewer, with Take control), ZumiBot records what they did as plain-language steps, with vault values masked, and Zumi Bot
turns the recording into a workflow step that replays it. The user has no particular first task in mind, so the step must suit
general website work: sign in, navigate, fill forms, read a value off a page, download a file.

## Goals

- Record clicks, typing, choices and navigation in an agent's browser as named steps ("Click button "Sign in""), not as
  screen coordinates or keystrokes.
- Never store a secret in a recording: a value the vault holds becomes a reference to its item and field; a password typed by
  hand that the vault does not hold must be mapped to a vault item before the recording can be used.
- One click from a finished recording to Zumi Bot, which builds the workflow (new or existing) with a **Browser** step.
- Replay with no model: fast, free per run, the same every time.
- When replay breaks (the site changed, a sign-in expired), fall back to an Agent step that finishes the job from where replay
  stopped, in the same browser, with the recording as its recipe.
- The Browser step hands the next step useful results: the final page, values the user chose to grab, downloaded files.

## Non-goals

- Self-repair: the backup agent finishes the run but never rewrites the recorded steps. The user records again.
- File uploads during recording or replay (an upload step is recorded as unsupported and blocks Make workflow step).
- Hover-only menus, drag and drop, canvas drawing, keyboard shortcuts other than Enter, Tab and Escape.
- Recording in another browser (the user's Chrome, the desktop shell's own windows).
- A general code export (Playwright script). The recording only feeds workflow steps.

## Anti-goals (failure even if it technically works)

- A replay that silently acts on the wrong element. Matching is strict; ambiguity fails the step into the backup path.
- A secret value in a recording, a workflow, a run, a log or a chat. Values travel only server memory → browser worker, as
  vault fills already do.
- A page that can add steps to a recording by dispatching its own events.
- A recording that starts streaming or controlling a browser without the user's explicit action.

## Approaches

1. **Agent follows the recording as a recipe** (an ordinary Agent step). Smallest build, copes when the site changes, but every
   run costs a model turn, is slower, and the agent may improvise.
2. **Exact replay, no model** (a new Browser step that repeats the recorded actions). Fast, free per run, predictable; fails when
   the site's layout changes.
3. **Selected by the user: exact replay with agent rescue.** Approach 2, plus Zumi Bot wires the Browser step's failure path
   (`onFailure: 'branch'`, the `error` port that already exists) to an Agent step that finishes the task. The wiring is plain
   workflow composition; the one new runtime piece is a browser handover (section 3), since today a browser with no viewer
   closes the moment its owner lets go, which would lose the page the rescue must continue from.

## How it works today (what this builds on)

- The viewer (`BrowserPanel.tsx`) sends raw mouse and key events over the browser WebSocket (`http/browserSocket.ts`) to
  `BrowserManager.input`, which forwards CDP input to Chromium in the browser worker (`chromiumAdapter.ts`). Nothing records
  them, and they are coordinates.
- Agents act through `BrowserManager.run(owner, command)`: `observe` returns elements with `ref`, `role`, `name`, `text` and
  `frame` host (`browserObservation.ts` `describe`), and `click`/`type`/`select`/`fillVault` act on a `ref` under a `stamp`.
  `fillVault` goes through `vaultFill.ts`, with its site, element and read-back checks, and card approvals.
- The viewer has no vault fill of its own; only agents fill from the vault.
- Workflows (`workflowRunner.ts`) run non-model steps directly (HTTP request, Transform). Failing kinds (`FAILING_KINDS`) take
  `onFailure: 'branch'`; a handled failure sends `failureText` (the error, then the visit's output) along its `error` edges.
- Zumi Bot builds workflows through `zumibot_automations` (`workflow_save`, authoring format in `core/automations/authoring.ts`).

## The design

### 1. Recording (in the browser panel)

**Starting.** The browser panel gets a **Record** toggle beside Take control. Turning it on takes control (only the controller
can act; it asks as Take control does, and fails the same way if another window controls the browser). A red chip shows
"Recording · N steps". The panel grows a step list under the page (a bottom sheet on a phone). Turning Take control off, losing
the connection, closing the panel or the browser restarting ends the recording; what was captured is kept as a draft.

**What is captured.** A recorder script in the page notes, in order:

| Action | Recorded as |
| --- | --- |
| URL typed in the panel's URL field, Back, Forward, Reload | `open {url}`, `back`, `forward`, `reload` (from the panel's own commands, not the page) |
| Click on an element | `click {target}` |
| Text entered in a field | `type {target, text}`: the field's final value when it loses focus or the next action starts, never each key |
| Choice in a `<select>` | `select {target, values}` |
| Enter, Tab or Escape in a field | `press {target, key}` |
| A new tab the page opens, a tab switch in the panel | `tab {index}` (index in the tab strip) |
| The user's answer to a page dialog (confirm, alert, prompt, "Leave site?") in the panel | `dialog {accept, text?}` (prompt text classified like any value, below) |
| A file chooser opening | `unsupported {what: 'upload'}` |
| **Grab text** (a panel tool: pick it, then click an element) | `grab {target, name}`: the user names the value (`total`) |

A **target** is the element as the agent's observation describes it: `{role, name, frame?, nth}`, where `role` and `name` come
from the same `describe` the observation uses (so replay matches what observation sees), `frame` is the frame host for a child
frame, and `nth` is its index among the page's elements with the same role, name and frame at record time. Consecutive
duplicates fold (two clicks on one field then typing keep the typing; a `type` followed by `press Enter` on the same field stays
two steps).

**Only real input.** The recorder runs in an isolated world (CDP `Page.addScriptToEvaluateOnNewDocument` with a `worldName`, and
a `Runtime.addBinding` bound to that world), so page scripts can neither call its binding nor replace its functions, and it
ignores events whose `isTrusted` is false. It only reports while a recording is on and the viewer holds control; agent commands
never produce recorded steps.

**Secrets.** Field values travel worker → manager only, in memory, and the manager classifies each one before anything is kept:

1. A value equal to a field of a vault item granted to this agent → `fill {target, item, field}` (the item's id; the list shows
   "Username ← Vault: Portal (username)"). Non-secret fields (username, email, contact fields) match too, so a vault change
   follows into the workflow.
2. A value in an `input[type=password]` that matches no granted item → `fill {target, item: null, field: 'password'}`, shown as
   "Password ← pick a vault item 🔒". The value is dropped at once.
3. Any other value that contains a secret of any vault item (the scrub's own list) → the same unmapped `fill`, value dropped.
4. Anything else stays literal text.

A card number, CVC or expiry typed by hand is handled by rule 1 or 3. The value is never written to disk, a log, the viewer
socket or a chat; the viewer only ever receives the classified step.

**Review.** Stop (or the recording ending) shows the list with, per step: delete, edit literal text, a vault picker on `fill`
steps (granted items whose kind has that field), **ask each run** on `type` and `open` steps (marks the value as workflow input,
with a short label the user types, default "Value N"), and Grab names. Buttons: **Discard** and **Make workflow step**, which is
disabled while any `fill` lacks an item or any `unsupported` step remains (each says why).

**Storage.** A recording is saved on stop as `<data>/browser-recordings.json` entries `{id, agent, createdAt, title, startUrl,
steps}` (no secrets by construction), at most 20 recordings of at most 200 steps each, oldest removed first, deleted on Discard.
An agent rename moves its recordings; deleting the agent deletes them. Sync carries the file like other settings files.

### 2. Making the workflow (Zumi Bot)

**Make workflow step** opens a new Zumi Bot chat with a draft in the composer, not sent:
"Make a workflow from my browser recording "<title>" (recording <id>)." The user can add what they want (a schedule, "add it to
my Invoices workflow", what to do with the result) and send.

Zumi Bot gets two automation tool changes:

- `recording_get {id}` returns the recording as the review list shows it: steps in words, vault references by item name and
  field, ask-each-run labels. Never a value.
- The authoring format gains a `browser` step: `{handle, name, kind: 'browser', agent, recording, inputs?, onFailure?}`.
  `recording` is the id; the server copies the steps into the step (Zumi Bot never writes targets, vault ids or text itself).
  `inputs` maps each ask-each-run label to a template (`{"Invoice month": "{{trigger.text}}"}`); a label with no template defaults
  to `{{input}}`. On an edit, a `browser` step sent without `recording` keeps its stored steps.

Zumi Bot's prompt gains a short paragraph: a Browser step always gets `onFailure: 'branch'` and an Agent step on its `error`
port, same agent, with a generic prompt: "A recorded browser replay stopped. The steps, which ones are done, and where it
stopped are below. Finish the remaining steps from the page your browser is on; don't repeat steps marked done," then
`{{input}}`. The recipe itself is not written into the prompt: the failure text carries it, built from the step's current
actions at failure time (section 3), so editing the step or Record again never leaves the rescue on an old recipe. *(Builder
check, my call.)*

### 3. The Browser step (replay)

**Shape** (`shared/src/workflows.ts`):

```ts
| (StepBase & Fails & { kind: 'browser'; agent: string; actions: BrowserAction[]; waitSeconds?: number })
```

`BrowserAction` is the recorded step union (`open`, `back`, `forward`, `reload`, `click`, `type`, `select`, `press`, `tab`,
`dialog`, `fill`, `grab`) with `text`/`url` holding a template when the value is asked each run, plus `ask?: string` (its label).
`waitSeconds` defaults to 10 (1–60). `browser` joins `FAILING_KINDS`. `problemsOf` adds: a loadable agent that is not Zumi Bot
and is not a Codex, ACP or remote agent (they have no ZumiBot browser), at least one action, every `fill` names an item, and no
`unsupported` action.

**Running.** The runner treats it like the HTTP step: out of the run's queue, answer back through it. It asks the agent's browser
for a lease as owner `{profileId, chatId: 'workflow:<runId>', turnId: <visitId>}` (same queue and cap as agent turns, so it
waits behind a turn using that browser and a turn waits behind it), then for each action:

1. `observe`.
2. Resolve the target: elements with the same role, name (whitespace collapsed, case ignored) and frame host. Exactly one →
   it; several → the one at `nth` if that many exist; none, or too few → observe again every 500 ms until `waitSeconds` runs
   out, then fail. No fuzzy match.
3. Act with the existing command (`click`, `type` with the filled text, `select`, `fillVault` for `fill`, a key press for
   `press`, `navigate` for `open`, `selectTab` for `tab`), then wait for the page to settle (load state, bounded by the same
   wait) before the next action.

Templates are filled raw (no model reads them); `open` URLs are percent-encoded per value, as the HTTP step does. A `fill` uses
the vault's normal path for that agent: grants, site checks, read-back. A card that is not yet approved for the site fails the
step with "Card not approved for <site>" (a workflow step has no chat to show an approval card in); the backup agent can ask in
its own chat. A `dialog` action answers the dialog that is open (none open within the wait fails the step); a dialog no action
expects fails the step ("The page opened a dialog"). A handoff never starts from a Browser step.

The lease is released at the step's end, failure or Stop. Stop aborts the current command. A restart fails a running Browser
visit ("Interrupted by a restart") rather than replaying again, since replay may not be safe to repeat; Retry runs it from the
start.

**Output** (JSON text, scrubbed like every browser result):

```json
{"url": "https://portal.example.com/invoices?month=3", "title": "Invoices", "text": "…visible text, at most 20 000 chars…",
 "grabbed": {"total": "€1 240.00"}, "downloads": [{"name": "invoice-march.pdf", "path": "<data>/workflow-files/<runId>/invoice-march.pdf"}]}
```

A Transform step reads fields from it (`grabbed.total`, `downloads[*].path`). Downloads during the visit are copied to
`<data>/workflow-files/<runId>/`, removed with the run when it ages out of `workflow-runs.json`.

**Failure text** names the step in words, then lists every action in words with done or not done, so the backup agent and the
run view say the same thing:

```
Step 4 of 7: couldn't find button "Sign in" within 10 s. Page: portal.example.com/login
Steps:
1. ✓ Open portal.example.com/login
2. ✓ Username ← vault item "Portal" (username)
3. ✓ Password ← vault item "Portal" (password)
4. ✗ Click button "Sign in"
5. – Type "March" in textbox "Search invoices"
...
```

Vault steps name the item and field (the agent fills them with `browser_fill_from_vault`); values never appear. The visit output
carries the same JSON as a success, as far as it got.

**Browser handover** *(builder check: needed so the rescue really continues from where replay stopped, which the user approved)*.
Today `endTurn` drops a lease and, with no viewer, the browser stops at once, losing tabs and half-filled forms. When a Browser
visit ends, done or failed, its browser stays open and reserved for that run for up to 2 minutes: the first Agent step of the
same agent that an edge from that visit starts (its `error` edge, or `out` for a step that carries on from the final page) gets
the lease ahead of any other waiter and finds the same tabs. Other demands for that agent's browser wait behind the reservation
as they wait behind a held lease. If no such step starts in time, or the run stops, the reservation ends and the normal idle
rules apply. The rescue turn observes first, as after any lease change.

**Watching.** It runs in the agent's real browser, so opening that agent's viewer during a run shows the replay live. Taking
control during a run pauses the step as it pauses an agent (the lease's manual takeover); releasing resumes it, observing again.

### Where it runs *(builder check, my call)*

A Browser step replays in the agent's browser on the server that runs the workflow, with that server's sign-ins. After a sync,
workflows run on the VPS only, and VPS and Local browser profiles are separate. No machine binding: a recording made on Local
that starts already signed in fails early on the VPS ("couldn't find …" on a sign-in page), the rescue signs in through the
vault (or asks the user with a handoff card), and the VPS profile keeps that sign-in, so later runs replay without the model.
Recording signed out makes the sign-in part of the replay instead. The Record toggle's tooltip says so in one line. A server
with no browser runtime fails the visit with the existing browser-unavailable message (a run-time check; `problemsOf` stays
static). `browser-recordings.json` syncs like other settings files: it holds no secrets.

### 4. Inspector and run view

- **Inspector** (`StepInspector.tsx`): agent, wait, the action list with the same per-step edits as the review (delete, edit
  text, vault picker, ask-each-run label and template), and **Record again**, which opens that agent's browser panel and, on
  Make workflow step, replaces this step's actions (after a confirm) instead of going to Zumi Bot.
- **Run view**: the visit shows the action reached and the failure text. A run whose backup Agent step ran is visible as the red
  `error` edge carrying output, as for any failure path. No extra badge.
- The canvas step palette gains **Browser** (no blank recording: adding one from the palette opens the inspector with Record).

## Constraints

- Secrets: values flow only server ↔ worker, never to the viewer, disk, logs, chats or Zumi Bot (CLAUDE.md conventions; vault
  doc's fill rules). The recording and the step store item ids only.
- Browser resource policy is unchanged: a Browser step starts Chromium only when it runs, and counts against the same cap.
- `--dangerously-skip-permissions` is never used; the Browser step has no model and no tools.
- New RPCs follow the three-place rule (`ZumiBotApi`, `rpc/handlers.ts`, `net/api.ts`); recording messages that need the
  controller's identity go over the browser WebSocket, as input does.
- Docs: a new `docs/architecture/browser-recording.md`, updates to `browser.md`, `workflow-steps.md`, `zumi-bot-automations.md`,
  `data.md`, and a user page in `zumi-bot-docs`.

## Settled during the builder check (builder's calls)

- A typed 2FA code matches the vault login's `code` field (the TOTP of the moment), so replay fills a fresh code.
- Replay resolves targets against every matching element in the page, not the observation's capped list (256 elements).
- `describe` names `<input type=submit|button|reset>` as a button with its value, so recorder and replay see a real name.
- `tab {index}` counts the tabs that existed when the replay started plus those it opened, in the order they opened.
- "Ask each run" on `open` keeps the URL's host literal: only path and query parts take a template (the HTTP step's rule).
- The Browser step offers Run step, like other steps.
- Each visit, Retry included, uses its own lease `turnId`.

## Left to the builder

Exact file and component boundaries; the recorder's event folding details; the page-settle signal; the review list's layout
in the current theme; how Make workflow step puts the draft in Zumi Bot's composer; test fixtures (the e2e fixture site gains a
small sign-in + form + download flow for a record → convert → replay → break → rescue test, with synthetic credentials only).

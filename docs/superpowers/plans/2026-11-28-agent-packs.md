# Agent Packs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Export an agent with its skills, workflows and routines as one `.zumipack` zip, and import one through a review screen that shows every hook, MCP server, skill and pre-allowed call before anything is written.

**Architecture:** Pure pack logic (manifest, placeholders, scrubbing, portable workflows/routines, review model, choices) lives in `zumi-bot-server/shared/src/agentPack*.ts` so both sides and later the site share it. The backend's `core/packs/` reads and writes zips with `node:zlib`, builds packs from the stores, stages uploads in memory under a token, and installs all-or-nothing with rollback. The frontend adds an export dialog (Agent Studio ⋯) and an import review (sidebar New menu and drop).

**Tech Stack:** TypeScript, Node ≥ 22 (`node:zlib`), React 19, vitest, existing RPC hub and HTTP router.

**Spec:** `docs/superpowers/specs/2026-11-28-agent-packs-design.md`

## Global Constraints

- **No commits.** User rule: never commit unless told. There are no commit steps; leave changes in the working tree.
- No new npm dependency. Zip via `node:zlib` (`inflateRawSync` with `maxOutputLength`, `deflateRawSync`) and an own CRC-32 table (engines allow Node 22.0, `zlib.crc32` needs 22.2).
- Format `"format": "zumibot-pack"`, `"version": 1`, extension `.zumipack`, media type `application/zip`.
- Limits, verbatim: 1 000 entries; 10 MB per file; 50 MB total uncompressed; ratio > 200:1 refused; upload ≤ 25 MB compressed; entry name ≤ 200 chars, depth ≤ 6; at most 3 staged packs, 30 minutes each; description ≤ 300 chars; skills keep `skillFiles.ts` limits (200 files, depth 4, `SKILL.md` ≤ 1 MB).
- Written skill files: mode 0644, or 0755 when listed in `exec`; nothing else.
- Errors leaving the server are `PACK_TEXT` sentences or bare codes, never a zip path, a value or CLI output. Secrets never in logs, URLs or errors.
- Import never records ACP/AG-UI launch trust: agents are written with `AgentStore.save(null, text)`, not the `agents:save` RPC.
- Workflows and routines install with `enabled: false`; step rules and `allowLocalNetwork` default unticked; Vault key, HTTP key, chat and email pickers default to none.
- Zumi Bot (`zumi-bot`) is never exported and never a valid import name.
- A new API method touches `ZumiBotApi` (`shared/src/types.ts`), `rpc/handlers.ts` and `frontend/src/net/api.ts`. Handlers check every argument.
- Frontend tests cover only pure modules in `src/state/` and `src/net/` (no DOM tests).
- Docs: new `docs/architecture/agent-packs.md`, an index line in `CLAUDE.md` (file stays under 16 KB; `shared/tests/repoDocs.test.ts` checks), a `core/packs/CLAUDE.md` pointer, a user page in `zumi-bot-docs` (see `docs/architecture/user-docs.md`), a CHANGELOG line.
- Run tests from the repo root: `npx vitest run <file>`; whole suite `npm test`; types `npm run typecheck`.

## Review Focus

1. **Windows-made packs (CRLF, BOM in agent files).** Scrub, rename and hook trimming keep working and keep the file's line endings. Test in Task 3.
2. **Sub-workflow cycles (A calls B calls A).** Export's closure terminates and includes each workflow once. Test in Task 6.
3. **Expired or unknown staging token.** `packs:install` answers `PACK_TEXT.expired`, writes nothing, never throws a stack to the client. Test in Task 7.
4. **Everything unticked.** Install is disabled with "Nothing to install" and the server refuses the same choices. Tests in Tasks 5 and 9.
5. **A workflow naming an agent whose file fails to load.** Export blocks that workflow with the agent's name (it cannot ship a file it cannot read). Test in Task 6.

---

### Task 1: Zip container (`zipFormat.ts`)

**Files:**
- Create: `zumi-bot-server/backend/src/core/packs/zipFormat.ts`
- Create: `zumi-bot-server/shared/src/agentPack.ts` (only `PACK_LIMITS` and `PACK_TEXT` in this task; Task 2 adds the rest)
- Test: `zumi-bot-server/backend/tests/core/packZip.test.ts`

**Interfaces:**
- Produces:
  - `PACK_LIMITS = { entries: 1000, fileBytes: 10_485_760, totalBytes: 52_428_800, uploadBytes: 26_214_400, ratio: 200, nameChars: 200, depth: 6, descriptionChars: 300, staged: 3, stagedMs: 1_800_000 } as const` (shared)
  - `PACK_TEXT` (shared) with at least: `notZip`, `unsafeEntry`, `tooBig`, `tooMany`, `unsupported`, `badManifest`, `newerVersion`, `missingFile`, `unlistedFile`, `notText`, `expired`, `nameTaken(name)`, `nothingToInstall`, `secretInFile(file)`, `agentShape(name)` ("<name>'s MCP servers or hooks can't be read safely. Open it in Agent Studio and save it first."), `exportFailed`, `installFailed`.
  - `class PackError extends Error` (message is a `PACK_TEXT` sentence).
  - `readZip(buf: Buffer, limits?: typeof PACK_LIMITS): Map<string, Buffer>` — throws `PackError`.
  - `writeZip(files: { name: string; data: Buffer; exec?: boolean }[]): Buffer`
  - `crc32(buf: Buffer): number`

- [ ] **Step 1: Write the failing tests**

Build archives with `writeZip`, and hostile ones with a small local helper that writes raw local/central records (name, method, sizes, external attributes) so headers can lie.

```ts
it('round-trips files, keeps exec bit in external attributes', () => {
  const zip = writeZip([{ name: 'manifest.json', data: Buffer.from('{}') }, { name: 'skills/a/run.sh', data: Buffer.from('x'), exec: true }])
  const out = readZip(zip)
  expect([...out.keys()]).toEqual(['manifest.json', 'skills/a/run.sh'])
  expect(out.get('skills/a/run.sh')!.toString()).toBe('x')
})
it.each(['../x', '/abs', 'a\\b', 'C:/x', 'a/../b', 'a\u0000b', 'a//b', 'x/'])('refuses unsafe name %s', (name) =>
  expect(() => readZip(rawZip([{ name, data: 'x' }]))).toThrow(PACK_TEXT.unsafeEntry))
it('refuses duplicate names, case-insensitively', () =>
  expect(() => readZip(rawZip([{ name: 'agents/A.md', data: '' }, { name: 'agents/a.md', data: '' }]))).toThrow(PACK_TEXT.unsafeEntry))
it('refuses a symlink entry (unix mode 0o120000 in external attributes)', () =>
  expect(() => readZip(rawZip([{ name: 'agents/a.md', data: 'x', mode: 0o120777 }]))).toThrow(PACK_TEXT.unsafeEntry))
it('refuses a declared size over 10 MB before inflating', () =>
  expect(() => readZip(rawZip([{ name: 'a', data: 'x', declaredSize: 10_485_761 }]))).toThrow(PACK_TEXT.tooBig))
it('stops a lying header while inflating', () =>
  expect(() => readZip(rawZip([{ name: 'a', data: Buffer.alloc(2_000_000), declaredSize: 10 }]))).toThrow(PACK_TEXT.tooBig))
it('refuses ratio over 200:1', () =>
  expect(() => readZip(rawZip([{ name: 'a', data: Buffer.alloc(1_000_000) }]))).toThrow(PACK_TEXT.tooBig))
it('refuses more than 1000 entries', () => { /* 1001 tiny entries */ expect(() => readZip(many)).toThrow(PACK_TEXT.tooMany) })
it.each(['zip64', 'encrypted', 'method12'])('refuses %s with PACK_TEXT.unsupported', (kind) =>
  expect(() => readZip(rawZip([{ name: 'a', data: 'x', [kind]: true }]))).toThrow(PACK_TEXT.unsupported))
it('refuses garbage', () => expect(() => readZip(Buffer.from('nope'))).toThrow(PACK_TEXT.notZip))
it('crc32 matches a known vector', () => expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926))
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run zumi-bot-server/backend/tests/core/packZip.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `zipFormat.ts`**

Reader: find the end-of-central-directory record (search the last 64 KiB + 22 bytes), walk central directory records, validate each name (relative, `/` only, no empty, `.` or `..` segment, no drive letter, no control chars, ≤ 200 chars, depth ≤ 6, no trailing `/`), refuse duplicates by lower-cased name, refuse `(externalAttrs >>> 16) & 0o170000` equal to `0o120000`, refuse flag bit 0 (encrypted) and ZIP64 markers (`0xffffffff` sizes/offsets), check declared size ≤ `fileBytes`, running total ≤ `totalBytes`, `uncompressed / max(compressed, 1) ≤ ratio`, then read the local header to find the data and inflate with `inflateRawSync(data, { maxOutputLength: min(declared, fileBytes) })` (a `RangeError`/`ERR_BUFFER_TOO_LARGE` becomes `PACK_TEXT.tooBig`), and check length and CRC equal the declared ones. Writer: deflate each file, local header + data, central directory with external attributes `(0o100644 or 0o100755) << 16`, version made by Unix (3), EOCD.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run zumi-bot-server/backend/tests/core/packZip.test.ts`
Expected: PASS.

---

### Task 2: Manifest, placeholders and pack assembly (`agentPack.ts`)

**Files:**
- Modify: `zumi-bot-server/shared/src/agentPack.ts`
- Test: `zumi-bot-server/shared/tests/agentPack.test.ts`

**Interfaces:**
- Consumes: `PACK_LIMITS`, `PACK_TEXT` (Task 1). Portable types come from Task 4, so declare `PortableWorkflow`/`PortableRoutine` imports from `./agentPackPortable` and land Task 4 before running `typecheck`.
- Produces:
  - `PACK_FORMAT = 'zumibot-pack'`, `PACK_VERSION = 1`, `PACK_EXT = '.zumipack'`
  - `interface PackManifest { format: 'zumibot-pack'; version: 1; name: string; description: string; createdWith: string; createdAt: string; main: string; agents: { name: string; file: string }[]; skills: { name: string; dir: string; files: string[]; exec: string[] }[]; workflows: { id: string; file: string }[]; routines: { id: string; file: string }[]; folders: { id: string; hint: string }[]; keys: { env: string; agents: string[] }[]; httpKeys: { id: string; label: string }[]; chats: { id: string; label: string }[]; emailAccounts: { id: string; label: string }[]; droppedFilters: { workflow: string; field: string }[] }`
  - `type PlaceholderKind = 'folder' | 'httpKey' | 'chat' | 'email'`
  - `placeholder(kind: PlaceholderKind, id: string): string` → `{{pack:<kind>:<id>}}`
  - `parsePlaceholder(s: string): { kind: PlaceholderKind; id: string } | null` (whole-string match only)
  - `ENTRY_RE: RegExp` — `^(manifest\.json|agents/[a-z0-9-]+\.md|skills/[a-z0-9-]+/[^\u0000]+|workflows/[A-Za-z0-9-]+\.json|routines/[A-Za-z0-9-]+\.json)$`
  - `parseManifest(text: string): PackManifest | { error: string }`
  - `interface Pack { manifest: PackManifest; agents: Map<string, string>; skills: Map<string, Map<string, Uint8Array>>; workflows: Map<string, PortableWorkflow>; routines: Map<string, PortableRoutine> }`
  - `assemblePack(entries: Map<string, Uint8Array>): Pack | { error: string }`
  - `packFileName(name: string): string` → sanitised like `exportFileName` + `.zumipack`

- [ ] **Step 1: Write the failing tests**

```ts
it('placeholder round trip', () => {
  expect(placeholder('folder', 'f1')).toBe('{{pack:folder:f1}}')
  expect(parsePlaceholder('{{pack:folder:f1}}')).toEqual({ kind: 'folder', id: 'f1' })
  expect(parsePlaceholder('x {{pack:folder:f1}}')).toBeNull()
})
it('refuses a newer version', () => expect(parseManifest(JSON.stringify({ ...good, version: 2 }))).toEqual({ error: PACK_TEXT.newerVersion }))
it('ignores unknown extra keys', () => expect(parseManifest(JSON.stringify({ ...good, future: 1 }))).not.toHaveProperty('error'))
it('refuses main not among agents, agent name failing NAME_PATTERN, description over 300', () => { /* 3 cases → badManifest */ })
it('refuses a manifest path not matching ENTRY_RE or outside its section', () => { /* agents[0].file = 'skills/x/SKILL.md' */ })
it('assemblePack refuses an entry the manifest does not list', () => expect(assemblePack(withExtra)).toEqual({ error: PACK_TEXT.unlistedFile }))
it('assemblePack refuses a listed file that is missing', () => expect(assemblePack(missing)).toEqual({ error: PACK_TEXT.missingFile }))
it('assemblePack refuses invalid UTF-8 in agent, workflow, routine or SKILL.md files', () => { /* Buffer.from([0xff]) */ })
it('assemblePack keeps binary skill files as bytes', () => { /* skills/a/logo.png stays Uint8Array */ })
it('assemblePack refuses a skill with more than 200 files or depth over 4', () => {})
it('packFileName strips path and control characters', () => expect(packFileName('a/b\u0007c')).toBe('abc.zumipack'))
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run zumi-bot-server/shared/tests/agentPack.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the produced functions in `shared/src/agentPack.ts`**

`assemblePack` reads `manifest.json` first, then requires the set of entry names to equal the set the manifest lists (plus `manifest.json`), decodes text with `new TextDecoder('utf-8', { fatal: true })`, parses workflow/routine JSON through `parsePortableWorkflow`/`parsePortableRoutine` (Task 4).

- [ ] **Step 4: Run to verify they pass** (after Task 4 lands, rerun)

Run: `npx vitest run zumi-bot-server/shared/tests/agentPack.test.ts`
Expected: PASS.

---

### Task 3: Agent file handling (`agentPackAgent.ts`)

**Files:**
- Create: `zumi-bot-server/shared/src/agentPackAgent.ts`
- Test: `zumi-bot-server/shared/tests/agentPackAgent.test.ts`

**Interfaces:**
- Consumes: `parseAgent`, `split`, frontmatter types (`shared/src/frontmatter.ts`), `VAULT_REF_PATTERN` (where `agentRunConfig.ts` takes it from; move it to shared if it lives in the backend).
- Produces:
  - `keepSecretValue(value: string, templates?: RegExp): boolean` — true when the value with every reference removed is empty or one scheme word (`bearer|token|basic|bot`, case-insensitive) plus spaces. Default reference pattern is `VAULT_REF_PATTERN`; workflows pass `/\{\{[^}]+\}\}/g`.
  - `scrubAgentForExport(text: string): { text: string } | { error: string }` — blanks `env` and `headers` values in `mcpServers` that fail `keepSecretValue`; refuses with `PACK_TEXT.agentShape(name)` when `mcpServers` or `hooks` is a shape it cannot walk.
  - `vaultRefsOf(text: string): string[]` — env names referenced by `${vault:NAME}` in `mcpServers`.
  - `hookIdsOf(hooks: HooksConfig): { id: string; event: string; matcher: string; command: string }[]` — `id = "<event>/<groupIndex>/<hookIndex>"`.
  - `prepareAgentForInstall(text: string, o: { name: string; hooks: Record<string, boolean>; servers: Record<string, boolean>; keyRenames: Record<string, string> }): string` — sets `name:`, drops unticked hooks (and empty groups/events) and servers, rewrites `${vault:OLD}` → `${vault:NEW}`.
  - `homeHits(files: { label: string; text: string }[], home: string, user: string): string[]` — labels of files containing the home path or `/<user>/` as a path segment.

- [ ] **Step 1: Write the failing tests**

```ts
it.each([['Bearer ${vault:GH}', true], ['${vault:GH}', true], ['  token ${vault:GH} ', true], ['abc123', false], ['Bearer abc ${vault:GH}', false], ['', true]])(
  'keepSecretValue(%s) is %s', (v, keep) => expect(keepSecretValue(v)).toBe(keep))
it('blanks plain env and header values, keeps vault refs and comments', () => {
  const out = scrubAgentForExport(agentWith({ env: { A: 'secret', B: '${vault:B}' }, headers: { Authorization: 'Bearer ${vault:T}', X: 'raw' } }))
  expect(out).toEqual({ text: expect.stringContaining('A: ""') })
  expect((out as { text: string }).text).toContain('B: ${vault:B}')
  expect((out as { text: string }).text).toContain('Authorization: Bearer ${vault:T}')
  expect((out as { text: string }).text).not.toContain('raw')
})
it('scrubs the map form of mcpServers too', () => {})
it('refuses an mcpServers shape it cannot walk', () => expect(scrubAgentForExport(weird)).toHaveProperty('error'))
it('keeps CRLF line endings and a BOM through scrub and prepare', () => { /* Review Focus 1 */ })
it('prepareAgentForInstall renames, drops hook PreToolUse/0/1 and server github, rewrites ${vault:GITHUB_TOKEN} to ${vault:GH}', () => {
  const out = prepareAgentForInstall(src, { name: 'coder-2', hooks: { 'PreToolUse/0/1': false }, servers: { github: false }, keyRenames: { GITHUB_TOKEN: 'GH' } })
  const p = parseAgent(out)
  expect(p.ok && p.fields.name).toBe('coder-2')
  expect(out).not.toContain('npx @mcp/github')
  expect(out).toContain('${vault:GH}')
})
it('homeHits finds /home/alice and the user segment, not "alice" inside a word', () => {})
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run zumi-bot-server/shared/tests/agentPackAgent.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement with the `yaml` library's document API** (`YAML.parseDocument` on the frontmatter, edit nodes, `String(doc)`), re-joining with the original head/body split and line ending, so comments and key order survive.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run zumi-bot-server/shared/tests/agentPackAgent.test.ts`
Expected: PASS.

---

### Task 4: Portable workflows and routines (`agentPackPortable.ts`)

**Files:**
- Create: `zumi-bot-server/shared/src/agentPackPortable.ts`
- Test: `zumi-bot-server/shared/tests/agentPackPortable.test.ts`

**Interfaces:**
- Consumes: `Workflow`, `WorkflowInput`, `Step`, `WorkflowTrigger` (`workflows.ts`), `Routine`, `RoutineInput` (`routines.ts`), `parseWorkflowInput` (`workflowInput.ts`), `placeholder`, `parsePlaceholder` (Task 2), `keepSecretValue` (Task 3).
- Produces:
  - `type PortableWorkflow = Omit<WorkflowInput, 'id' | 'enabled'> & { packId: string }`
  - `type PortableRoutine = Omit<RoutineInput, 'id' | 'enabled'> & { packId: string }`
  - `interface PortableLookup { rooms: Record<string, { members: string[]; role: string; cwd: string } | null>; chatTitle: Record<string, string>; keyEnv: Record<string, string>; loginName: Record<string, string>; workflowPackId: Record<string, string> }`
  - `class PortableBuilder { constructor(home: string, lookup: PortableLookup); workflow(w: Workflow, packId: string): PortableWorkflow | { error: string }; routine(r: Routine, packId: string): PortableRoutine | { error: string }; refs(): Pick<PackManifest, 'folders' | 'httpKeys' | 'chats' | 'emailAccounts' | 'droppedFilters'> }` — one folder id per distinct path (`hint` = last segment, `home` for the home folder or above), template-room steps converted to the members form, HTTP credential-looking headers blanked unless `keepSecretValue(v, /\{\{[^}]+\}\}/g)`, webhook `sample` → `null`, Room/routine `section` dropped, `chat.id`/`chat.folder`/`workflow.id` filters dropped into `droppedFilters`.
  - `agentsNamedByWorkflow(w: Workflow | PortableWorkflow): string[]` — Agent/For each `agent`, Room `members`, step-rule `agent`, `command.agent`, event trigger filters on `agent`.
  - `agentsNamedByRoutine(r: Routine | PortableRoutine): string[]`
  - `childWorkflowsOf(w: Workflow | PortableWorkflow): string[]` — Sub-workflow `workflow` values.
  - `interface PortableFill { folders: Record<string, string | null>; httpKeys: Record<string, string | null>; chats: Record<string, string | null>; emailAccounts: Record<string, string | null>; workflowIds: Record<string, string>; renames: Record<string, string>; keepRule(stepId: string, index: number): boolean; keepLocalNetwork(stepId: string): boolean }`
  - `fromPortableWorkflow(p: PortableWorkflow, fill: PortableFill): WorkflowInput` — `id: null`, `enabled: false`, placeholders filled (`null` → `''`), renames applied, unkept rules and `allowLocalNetwork` removed.
  - `fromPortableRoutine(p: PortableRoutine, fill: PortableFill): RoutineInput`
  - `parsePortableWorkflow(v: unknown): PortableWorkflow` / `parsePortableRoutine(v: unknown): PortableRoutine` — via `parseWorkflowInput`/the routine parser shape with `id: null, enabled: false`, then re-attach `packId`; throw on refusal.

- [ ] **Step 1: Write the failing tests**

```ts
it('replaces folders with placeholders and keeps only the last segment', () => {
  const b = new PortableBuilder('/home/alice', lookup)
  const p = b.workflow(wf({ agentCwd: '/home/alice/src/my-repo' }), 'wf1') as PortableWorkflow
  expect(JSON.stringify(p)).not.toContain('/home/alice')
  expect(b.refs().folders).toEqual([{ id: 'f1', hint: 'my-repo' }])
})
it('gives the home folder the hint "home"', () => {})
it('converts a template room step to members form; errors when the room is gone', () => {})
it('maps HTTP key, chat and email account ids to placeholders with labels', () => {})
it('blanks Authorization: Bearer abc, keeps Authorization: Bearer {{key}} and Content-Type', () => {})
it('drops chat.id filters into droppedFilters and keeps agent filters', () => {})
it('agentsNamedByWorkflow covers steps, members, rules, command picks and agent filters', () => {})
it('fromPortableWorkflow lands off, applies renames everywhere, drops unkept rule 0 of step s1 and allowLocalNetwork', () => {
  const input = fromPortableWorkflow(p, fill({ renames: { coder: 'coder-2' }, keepRule: () => false, keepLocalNetwork: () => false }))
  expect(input.enabled).toBe(false)
  expect(input.id).toBeNull()
  expect(JSON.stringify(input)).not.toContain('"coder"')
  expect(stepOf(input, 's1').rules).toBeUndefined()
})
it('round trip: builder output survives parsePortableWorkflow', () => {})
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run zumi-bot-server/shared/tests/agentPackPortable.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the produced functions** (walk each `Step` kind with a `switch` ending in `assertNever`, so a new step kind fails typecheck here).

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run zumi-bot-server/shared/tests/agentPackPortable.test.ts zumi-bot-server/shared/tests/agentPack.test.ts`
Expected: PASS.

---

### Task 5: Review model and choices (`agentPackReview.ts`)

**Files:**
- Create: `zumi-bot-server/shared/src/agentPackReview.ts`
- Test: `zumi-bot-server/shared/tests/agentPackReview.test.ts`

**Interfaces:**
- Consumes: `Pack` (Task 2), `hookIdsOf`, `vaultRefsOf` (Task 3), `agentsNamedByWorkflow`, `agentsNamedByRoutine` (Task 4), `parseAgent`.
- Produces:
  - `interface PackLocal { agentNames: string[]; reserved: string[]; skillNames: string[]; apiKeys: { id: string; name: string; env: string; workflows: boolean }[]; logins: { id: string; name: string }[]; chats: { id: string; title: string }[] }`
  - `interface ReviewAgent { packName: string; engine: string; model: string | null; description: string; tools: string[] | null; commands: { name: string; description: string }[]; servers: { name: string; command: string | null; args: string[]; url: string | null; envNames: string[]; blank: string[] }[]; hooks: { id: string; event: string; matcher: string; command: string }[]; plugins: { id: string; on: boolean }[]; skillsOff: string[]; acp: { command: string; args: string[] } | null; agui: { endpoint: string } | null; memory: string | null; computerUse: boolean; clash: boolean; suggestedName: string; blocked: string | null }`
  - `interface ReviewSkill { name: string; description: string; files: { path: string; bytes: number; exec: boolean }[]; clash: boolean }`
  - `interface ReviewAutomation { id: string; name: string; trigger: string; steps: { id: string; kind: string; name: string }[]; agents: string[]; rules: { stepId: string; index: number; tool: string; command: string | null }[]; localNetwork: string[]; folders: string[]; droppedFilters: string[] }`
  - `interface PackReview { token: string; name: string; description: string; createdWith: string; main: string; agents: ReviewAgent[]; skills: ReviewSkill[]; workflows: ReviewAutomation[]; routines: ReviewAutomation[]; folders: { id: string; hint: string }[]; keys: { env: string; agents: string[] }[]; httpKeys: { id: string; label: string }[]; chats: { id: string; label: string }[]; emailAccounts: { id: string; label: string }[]; local: Pick<PackLocal, 'apiKeys' | 'logins' | 'chats'>; defaults: PackChoices }`
  - `interface PackChoices { agents: Record<string, { install: boolean; name: string; hooks: Record<string, boolean>; servers: Record<string, boolean> }>; skills: Record<string, { install: boolean; replace: boolean }>; workflows: Record<string, { install: boolean; rules: Record<string, boolean>; localNetwork: Record<string, boolean> }>; routines: Record<string, { install: boolean }>; folders: Record<string, string | null>; keys: Record<string, string | null>; httpKeys: Record<string, string | null>; chats: Record<string, string | null>; emailAccounts: Record<string, string | null> }` — `rules` keyed `"<stepId>/<index>"`.
  - `reviewOf(pack: Pack, local: PackLocal, token: string): PackReview` — defaults: everything ticked except clashing skills' `replace`, every rule and `localNetwork` false, every picker `null`; clash or reserved name → `suggestedName` = first free `<name>-N` (N from 2); a `blocked` agent (failing its save checks, set by the backend after) is unticked.
  - `installBlockers(review: PackReview, c: PackChoices): string[]` — "Nothing to install"; an empty or taken or invalid rename (`PACK_TEXT.nameTaken`); two agents renamed to one name; a ticked workflow/routine needing an unticked agent; a folder used by a ticked item with no pick.
  - `withAgentInstall(review: PackReview, c: PackChoices, packName: string, on: boolean): PackChoices` — unticking an agent unticks the workflows/routines that name it.

- [ ] **Step 1: Write the failing tests**

```ts
it('defaults: rules and localNetwork off, pickers null, clashing skill not replaced', () => {})
it('suggests coder-2 when coder is taken and zumi-bot-2 for zumi-bot', () => {})
it('lists hooks with exact command, servers with command/args and env names, flags blank values', () => {})
it('installBlockers: nothing ticked → ["Nothing to install"]', () => expect(installBlockers(r, allOff(r))).toEqual([PACK_TEXT.nothingToInstall]))
it('installBlockers: missing folder for a ticked workflow, duplicate rename, taken name', () => {})
it('withAgentInstall cascades to workflows and routines naming the agent', () => {})
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run zumi-bot-server/shared/tests/agentPackReview.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the produced functions.**

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run zumi-bot-server/shared/tests/agentPackReview.test.ts`
Expected: PASS.

---

### Task 6: Export on the server

**Files:**
- Create: `zumi-bot-server/backend/src/core/packs/exportPack.ts`
- Create: `zumi-bot-server/backend/src/core/packs/packService.ts`
- Create: `zumi-bot-server/backend/src/http/packs.ts`
- Modify: `zumi-bot-server/backend/src/http/server.ts` (route `GET /api/packs/export`, behind the gate, next to the chat export route)
- Modify: `zumi-bot-server/backend/src/app.ts` (build `PackService`, pass to handlers and HTTP)
- Modify: `zumi-bot-server/shared/src/types.ts`, `zumi-bot-server/backend/src/rpc/handlers.ts`, `zumi-bot-server/frontend/src/net/api.ts` (`packs.exportPlan`, `packs.exportPreview`)
- Modify: `zumi-bot-server/shared/src/agentPack.ts` (add `ExportRequest`, `ExportPlan`, `ExportPreview`, `PACK_EXPORT_ROUTE`, `packExportUrl`, `parsePackExportQuery`)
- Test: `zumi-bot-server/backend/tests/core/packExport.test.ts`, `zumi-bot-server/backend/tests/http/packs.test.ts`

**Interfaces:**
- Consumes: Tasks 1–5; `AgentStore.list/read`, `listSkillDirs` and the user skills root (`join(claudeDir, 'skills')`, `claudeDir` = `CLAUDE_CONFIG_DIR` or `~/.claude` as `extensionsService.ts#pathsOf`), `WorkflowStore.list`, `RoutineStore.list`, `ChatStore.get` (room members/role/cwd and chat titles), `VaultStore.list()/grantedTo()/secrets()`.
- Produces:
  - `interface ExportRequest { agent: string; name: string; description: string; skills: string[]; workflows: string[]; routines: string[]; omitKeys: string[] }`
  - `interface ExportPlan { agent: string; skills: { name: string; description: string; blocked: string | null }[]; workflows: { id: string; name: string; adds: { agents: string[]; workflows: string[] }; blocked: string | null }[]; routines: { id: string; name: string; adds: { agents: string[] }; blocked: string | null }[]; keys: { env: string; source: 'ref' | 'grant' }[] }`
  - `interface ExportPreview { review: Omit<PackReview, 'token' | 'local' | 'defaults'>; homeHits: string[]; error: string | null }`
  - `PACK_EXPORT_ROUTE = '/api/packs/export'`; `packExportUrl(r: ExportRequest): string` (repeat params `skill`, `workflow`, `routine`, `omitKey`); `parsePackExportQuery(q: URLSearchParams): ExportRequest | null`
  - `exportPlan(src: PackSources, agent: string): Promise<ExportPlan>`
  - `buildPack(src: PackSources, req: ExportRequest): Promise<{ pack: Pack; files: { name: string; data: Buffer; exec?: boolean }[]; homeHits: string[] }>` — throws `PackError`.
  - `class PackService { exportPlan(agent: string): Promise<ExportPlan>; exportPreview(req: ExportRequest): Promise<ExportPreview>; exportZip(req: ExportRequest): Promise<{ fileName: string; data: Buffer }>; /* Task 7 adds stage/install/discard */ }`
  - RPCs `packs:exportPlan(agent)`, `packs:exportPreview(req)`.
  - `servePackExport(req: IncomingMessage, res: ServerResponse, svc: PackService): Promise<void>` — 200 `application/zip`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, attachment name via `asciiName`/`encode5987`; 400 bad query, 404 unknown agent, 422 `{error}` for a `PackError`.

- [ ] **Step 1: Write the failing tests** (temp agents dir, skills root, data dir with real stores, as `agentStore.test.ts` and the workflow tests set them up)

```ts
it('plan lists skills, workflows and routines naming the agent, with what each adds', () => {})
it('plan blocks a workflow naming zumi-bot, one naming an agent that fails to load (by name), a skill that is a symlink', () => {})
it('closure follows sub-workflows transitively and terminates on a cycle', () => { /* Review Focus 2 */ })
it('pack has blanked plain env values, kept vault refs, no full home path in folder fields', () => {})
it('refuses when a Vault API key value appears in any file, naming the file only', async () => {
  await expect(buildPack(src, req)).rejects.toThrow(PACK_TEXT.secretInFile('agents/reviewer.md'))
})
it('keys list refs, agui.authKey, acp.authEnv and granted env names, minus omitKeys', () => {})
it('reports homeHits for a hook command holding /home/<user>', () => {})
it('reads an agent from a nested agents subfolder', () => {})
it('zip written by exportZip reads back through readZip + assemblePack', () => {})
// http/packs.test.ts
it('GET /api/packs/export needs the session, answers application/zip with no-store and an attachment name', () => {})
it('GET /api/packs/export with a bad query is 400, unknown agent 404', () => {})
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run zumi-bot-server/backend/tests/core/packExport.test.ts zumi-bot-server/backend/tests/http/packs.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** `PackSources` is the narrow interface `exportPack.ts` declares over the stores (only the methods listed in Consumes). Secret belt: every file's text tested with `includes` against `vault.secrets().values` (and the card digit runs), before zipping.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run zumi-bot-server/backend/tests/core/packExport.test.ts zumi-bot-server/backend/tests/http/packs.test.ts`
Expected: PASS.

---

### Task 7: Stage and install on the server

**Files:**
- Create: `zumi-bot-server/backend/src/core/packs/stagedPacks.ts`
- Create: `zumi-bot-server/backend/src/core/packs/installPack.ts`
- Create: `zumi-bot-server/backend/src/core/agents/agentSaveChecks.ts` (moved out of the `agents:save` handler: ACP `refusedArg`, daily-cap engine check, AG-UI URL and address check)
- Modify: `zumi-bot-server/backend/src/rpc/handlers.ts` (`agents:save` calls `agentSaveChecks`; add `packs:install`, `packs:discard`)
- Modify: `zumi-bot-server/backend/src/core/extensions/skillFiles.ts` (add `createSkillFolder`)
- Modify: `zumi-bot-server/backend/src/core/packs/packService.ts`, `http/packs.ts`, `http/server.ts` (`POST /api/packs/stage`)
- Modify: `zumi-bot-server/shared/src/types.ts`, `frontend/src/net/api.ts` (`packs.install`, `packs.discard`)
- Test: `zumi-bot-server/backend/tests/core/packInstall.test.ts`, `zumi-bot-server/backend/tests/core/agentSaveChecks.test.ts`, extend `backend/tests/http/packs.test.ts`

**Interfaces:**
- Consumes: Tasks 1–6; `AgentStore.save(null, text)`, `AgentStore.trash`, `routineEditing().save(input, { webhookWithoutSample: true })` and `.remove(id)`, `workflowEditing().save(input, { ensureHook: true })` and `.remove(id)`, `VaultStore.save(input)` (grant = save with `agents` extended, no secret fields), `removeSkill`, `listSkillDirs`, the trash function, `readBody(req, max)`.
- Produces:
  - `agentSaveChecks(fields: AgentFields, d: { aguiEndpoint?: { allowLocal: boolean; lookup?: unknown } }): Promise<string | null>` — the sentence the handler returned before, or null.
  - `createSkillFolder(root: string, name: string, files: { path: string; data: Uint8Array; exec: boolean }[]): Promise<string>` — non-recursive `mkdir` of `<root>/<name>` (EEXIST → `EXT_TEXT.notEditable`), every path through `assertInside`, modes 0644/0755, removes the folder on any failure; returns the folder.
  - `class StagedPacks { constructor(o?: { max?: number; ttlMs?: number; now?: () => number }); add(pack: Pack): string; get(token: string): Pack | null; discard(token: string): void }` — token = 32 random bytes base64url; oldest dropped past `max` (3); expired after `ttlMs` (30 min).
  - `type InstallResult = { ok: true; main: string | null; agents: string[]; skills: string[]; workflows: string[]; routines: string[] } | { ok: false; error: string }`
  - `installPack(d: InstallDeps, pack: Pack, choices: PackChoices): Promise<InstallResult>` with `InstallDeps` declared in `installPack.ts` over exactly the methods in Consumes plus `reservedNames(): string[]`.
  - `PackService.stage(buf: Buffer): Promise<PackReview>`, `PackService.install(token: string, choices: PackChoices): Promise<InstallResult>`, `PackService.discard(token: string): void`
  - `handlePackStage(req, res, svc)` — POST only (405 else), body cap `PACK_LIMITS.uploadBytes` (413), 422 `{error}` for a `PackError`, 200 `PackReview`.
  - RPCs `packs:install(token, choices)` (choices checked shape by shape: records of booleans/strings/null only), `packs:discard(token)`.

- [ ] **Step 1: Write the failing tests**

```ts
it('agentSaveChecks returns the same sentences the handler did (refused ACP arg, uncappable engine, private AG-UI address)', () => {})
it('createSkillFolder refuses an existing name and writes 0755 only for exec files', () => {})
it('StagedPacks drops the oldest past 3 and expires after 30 minutes', () => {})
it('install writes skills, agents, grants, workflows (children first, ids remapped), routines — all off', () => {})
it('install records no launch trust for an ACP agent', () => { /* the launchTrust fake is never called */ })
it('install refuses a name taken since the review, writing nothing', () => {})
it.each(['skill', 'agent', 'grant', 'workflow', 'routine'])('a failure at %s undoes everything written before it', () => {})
it('Replace moves the old skill to the Trash and a rollback restores it', () => {})
it('expired or unknown token → { ok: false, error: PACK_TEXT.expired }, nothing written', () => { /* Review Focus 3 */ })
it('all unticked → { ok: false, error: PACK_TEXT.nothingToInstall }', () => { /* Review Focus 4 */ })
it('a picked key with another env name is granted and the agent refs are rewritten', () => {})
// http
it('POST /api/packs/stage: session and same-origin required, 413 over 25 MB, 422 on a bad zip, 200 review, nothing on disk', () => {})
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run zumi-bot-server/backend/tests/core/packInstall.test.ts zumi-bot-server/backend/tests/core/agentSaveChecks.test.ts zumi-bot-server/backend/tests/http/packs.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** Install order and rollback exactly as the spec's Install section: validate everything (blockers via `installBlockers`, then `parseWorkflowInput`/`parseRoutineInput` on every `fromPortable*` result) before the first write; keep an undo list of closures; on error run it in reverse, log codes only, return `PACK_TEXT.installFailed`. `stage` runs `readZip` → `assemblePack` → `reviewOf` with `PackLocal` from the stores, then marks agents failing `agentSaveChecks` as `blocked`.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run zumi-bot-server/backend/tests/core/packInstall.test.ts zumi-bot-server/backend/tests/core/agentSaveChecks.test.ts zumi-bot-server/backend/tests/http/packs.test.ts zumi-bot-server/backend/tests/rpc`
Expected: PASS (the existing `agents:save` handler tests too).

---

### Task 8: Export dialog (frontend)

**Files:**
- Create: `zumi-bot-server/frontend/src/state/agentPackExport.ts`
- Create: `zumi-bot-server/frontend/src/net/agentPacks.ts`
- Create: `zumi-bot-server/frontend/src/components/AgentPackExport.tsx`
- Modify: `zumi-bot-server/frontend/src/components/AgentEditor.tsx` (More menu item **Export pack…**, `data-testid="editor-export-pack"`, hidden for Zumi Bot and an unsaved agent)
- Test: `zumi-bot-server/frontend/tests/agentPackExport.test.ts`, `zumi-bot-server/frontend/tests/agentPacks.test.ts`

**Interfaces:**
- Consumes: `api.packs.exportPlan`, `api.packs.exportPreview` (Task 6), `packExportUrl`, `packFileName`, `PACK_TEXT`.
- Produces:
  - `interface ExportDraft { name: string; description: string; skills: Set<string>; workflows: Set<string>; routines: Set<string>; omitKeys: Set<string> }`
  - `draftOf(plan: ExportPlan): ExportDraft` — name = agent name, nothing ticked, `omitKeys` empty.
  - `exportRequestOf(agent: string, d: ExportDraft): ExportRequest`
  - `exportNameError(name: string): string | null` (`NAME_PATTERN`), `descriptionError(text: string): string | null` (≤ 300)
  - `addsOf(plan: ExportPlan, d: ExportDraft): { agents: string[]; workflows: string[] }` — union of ticked items' `adds`.
  - `packError(status: number | null): string` — fixed sentences (connection, 401 signed out, 413 too big, 422 shows the server's `PACK_TEXT` sentence only if it is one of `PACK_TEXT`'s values, else generic).
  - `downloadPack(req: ExportRequest): Promise<void>` — fetch `packExportUrl`, blob, save via the same anchor approach as `saveText` in `net/chatExport.ts` (generalise it to take a `Blob` as `saveBlob`).

- [ ] **Step 1: Write the failing tests**

```ts
it('draftOf ticks nothing and names the pack after the agent', () => {})
it('exportRequestOf maps sets to sorted arrays', () => {})
it('exportNameError rejects "My Pack" and accepts "my-pack"', () => {})
it('addsOf unions agents and sub-workflows of ticked workflows', () => {})
it('packError never echoes a server string that is not a PACK_TEXT value', () => {})
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run zumi-bot-server/frontend/tests/agentPackExport.test.ts zumi-bot-server/frontend/tests/agentPacks.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the state and net modules, then `AgentPackExport.tsx`:** name and description fields, Skills / Workflows / Routines tick lists with greyed `blocked` rows and their reason, "Also adds" line, key names list with ticks for `source: 'grant'` names, a **What you are sharing** section rendering `exportPreview(...).review` agents (tools, hooks, servers with exact commands, step rules) refreshed on each tick change, the home-path hits list, the preview `error` as a banner that disables Download, and **Download**. Follow the existing dialog components' structure and focus handling (`ExportDialog.tsx`).

- [ ] **Step 4: Run to verify they pass, and typecheck**

Run: `npx vitest run zumi-bot-server/frontend/tests/agentPackExport.test.ts zumi-bot-server/frontend/tests/agentPacks.test.ts && npm run typecheck`
Expected: PASS, no type errors.

---

### Task 9: Import review (frontend)

**Files:**
- Create: `zumi-bot-server/frontend/src/state/agentPackImport.ts`
- Create: `zumi-bot-server/frontend/src/components/AgentPackImport.tsx`
- Modify: `zumi-bot-server/frontend/src/net/agentPacks.ts` (`stagePack`)
- Modify: `zumi-bot-server/frontend/src/components/Sidebar.tsx` (New menu item **Import agent pack…**, `data-testid="new-menu-import-pack"`; dropping a `.zumipack` on the agents list)
- Modify: the app shell that opens Agent Studio (open the main agent after install)
- Test: `zumi-bot-server/frontend/tests/agentPackImport.test.ts`

**Interfaces:**
- Consumes: `PackReview`, `PackChoices`, `installBlockers`, `withAgentInstall` (Task 5); `api.packs.install`, `api.packs.discard` (Task 7); `api.pickFolder(null)`.
- Produces:
  - `stagePack(file: Blob): Promise<PackReview>` — `POST /api/packs/stage`, `Content-Type: application/zip`, errors through `packError`.
  - `isPackFile(name: string): boolean` — ends with `.zumipack`, case-insensitive.
  - `setHook(c: PackChoices, agent: string, hookId: string, on: boolean): PackChoices`, `setServer(...)`, `setRule(c, workflowId, ruleKey, on)`, `setLocalNetwork(c, workflowId, stepId, on)`, `setPick(c, kind: 'folders' | 'keys' | 'httpKeys' | 'chats' | 'emailAccounts', id: string, value: string | null)`, `setRename(c, agent, name)`, `setSkill(c, name, patch: Partial<{ install: boolean; replace: boolean }>)` — immutable updates.
  - `keyOptions(review: PackReview): { id: string; label: string }[]` (all API keys), `httpKeyOptions(review)` (only `workflows: true`), `chatOptions(review)`, `loginOptions(review)`.
  - `afterInstall(r: InstallResult): { open: string | null; notice: string }` — opens `main`, else the first installed agent, else none.

- [ ] **Step 1: Write the failing tests**

```ts
it('isPackFile accepts DEV.ZUMIPACK, rejects pack.zip', () => {})
it('setRule toggles one rule without touching others', () => {})
it('setPick to null clears a key pick', () => {})
it('httpKeyOptions lists only keys with workflows on', () => {})
it('everything unticked shows the blocker "Nothing to install"', () => { /* Review Focus 4, via installBlockers */ })
it('afterInstall opens main, else first agent, else nothing', () => {})
```

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run zumi-bot-server/frontend/tests/agentPackImport.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the state module, then `AgentPackImport.tsx` matching the spec's approved sketch:** the run-commands banner; one section per agent (main first) with tools, commands, hooks and servers as tick rows showing the exact command, blank-value flags, plugins, ACP/AG-UI launch, the rename field on clash, a greyed blocked agent with its reason; Skills with file lists and **Replace mine**; Workflows/Routines with trigger, steps, red unticked step-rule and local-network rows, dropped filters; Folders with **Pick…** (`api.pickFolder(null)`); Keys, HTTP keys, chats, email pickers defaulting to none; blockers listed above **Install**, which is disabled while any exist. Cancel and closing call `packs.discard`.

- [ ] **Step 4: Run to verify they pass, and typecheck**

Run: `npx vitest run zumi-bot-server/frontend/tests/agentPackImport.test.ts && npm run typecheck`
Expected: PASS, no type errors.

---

### Task 10: End-to-end round trip and docs

**Files:**
- Create: `zumi-bot-server/e2e/packs.e2e.mjs` (on `e2e/harness.mjs`, modelled on `e2e/export.e2e.mjs`)
- Modify: root `package.json` (`"e2e:packs": "npm run build:server && node zumi-bot-server/e2e/packs.e2e.mjs"`)
- Create: `docs/architecture/agent-packs.md`
- Create: `zumi-bot-server/backend/src/core/packs/CLAUDE.md` (pointer to the doc, like the other folder pointers)
- Modify: `CLAUDE.md` (one index line under Docs by area: `- [Agent packs](docs/architecture/agent-packs.md): core/packs/, shared/src/agentPack*.ts, AgentPack*.tsx`)
- Modify: `docs/architecture/agents.md` (one sentence: Agent Studio's More menu has Export pack…, link to the new doc) and `docs/architecture/data.md` only if a data-dir file was added (none planned)
- Create or modify: a user page in `zumi-bot-docs` per `docs/architecture/user-docs.md`
- Modify: `CHANGELOG.md` (unreleased section line)

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Write the e2e script**

Server A: create agent `reviewer` with a hook, an own MCP server holding a plain env value and a `${vault:GH}` env value, a user skill `pr-review` with an exec script, a workflow naming `reviewer` and `coder` with a step rule. Export through the UI dialog (tick skill and workflow), save the file. Server B (fresh data dir, an existing agent `coder`): import through the UI, check the review shows the hook command, the server command, `GH` key row, `coder` clash with `coder-2`, the step rule unticked; pick a folder; Install. Assert on disk: `reviewer.md` and `coder-2.md` exist, the plain env value is `""`, the skill script is 0755, the workflow is off and names `coder-2`, its step has no rules.

- [ ] **Step 2: Run it**

Run: `npm run e2e:packs`
Expected: exits 0.

- [ ] **Step 3: Write the docs** (architecture doc in the house style: what is in a pack, export, import, zip safety, honest limits — imported skills reach every agent, home path only flagged outside folder fields, no author signing)

- [ ] **Step 4: Run the whole suite and typecheck**

Run: `npm test && npm run typecheck`
Expected: all pass, including `shared/tests/repoDocs.test.ts` (CLAUDE.md under 16 KB).

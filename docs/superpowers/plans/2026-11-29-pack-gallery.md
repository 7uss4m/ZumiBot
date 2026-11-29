# Agent Pack Gallery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `zumibot.run/packs` lists community agent packs, each with its own page at `/packs/<slug>` showing the importer's review and a `.zumipack` download, built from unzipped pack folders in `zumi-bot-gallery/`.

**Architecture:** A Vite plugin in the site loads every `zumi-bot-gallery/packs/<slug>/` at build time through one Node module (`galleryPack.ts`) that zips with the app's `writeZip`, reads back with `readZip` + `assemblePack`, runs `reviewOf` and a secret scan. The plugin emits the zips, serves the cards to the bundle as a virtual module, and writes one HTML page per pack from a template with the pack's data in a JSON block. The same loader is the CI gate (`tests/gallery.test.ts`).

**Tech Stack:** Vite 8 (rolldown), React 19, vitest, Node 22; pack code from `zumi-bot-server/shared/src/agentPack*.ts` and `zumi-bot-server/backend/src/core/packs/zipFormat.ts`.

**Spec:** `docs/superpowers/specs/2026-11-29-pack-gallery-design.md`

## Global Constraints

- Never commit: the owner commits. Every task ends with tests green and the change left uncommitted.
- The site makes no network request at run time; CSP in `vercel.json` stays unchanged (`connect-src 'none'`, `script-src 'self'`).
- The site links to no file inside the repo; the repo's home page (`GITHUB_URL`) is the only GitHub link.
- No "verified", "safe" or "endorsed" wording anywhere. Pack page warning copy, exact: "Community pack. ZumiBot checked its format, not its intent. Read what it does below; the app shows the same review again before installing."
- License copy, exact: "Packs are shared under ZumiBot's license (MIT + Commons Clause). Opening a pull request means you agree to it."
- Slug: `^[a-z0-9]+(-[a-z0-9]+)*$`, at most 60 characters, equals its folder name.
- `gallery.json`: exactly `author` (GitHub handle), `tags` (1 to 3, from `GALLERY_TAGS`, unique), `added` (`YYYY-MM-DD`, a real date). Unknown keys refused.
- Only `src/galleryPack.ts` imports pack code (shared `agentPack*` and backend `zipFormat`).
- Dependencies pinned to exact versions.
- Comments short, saying why.
- Every page is prerendered (`src/prerender.tsx`, `scripts/prerender.mjs`, `fillRoot`) and hydrated by `mount.ts`: nothing read from the browser may change a page's first render (see "Prerender" in `docs/architecture/updates.md`). The pack data block lives outside `<div id="root"></div>`.
- Page names: `/packs` (root `packs.html`) and `/packs/<slug>` (generated `dist/packs/<slug>.html`); downloads `/packs/<slug>.zumipack`.

## Review Focus

- A prompt, instruction or file name in a pack containing `</script>`, `<!--` or HTML: the pack page shows it as text and the JSON block cannot be broken out of (Task 3 test `packPageHtml escapes script breakouts`).
- A skill with a binary file (an image): the zip round trip keeps its bytes and the secret scan skips it instead of failing as not-UTF-8 (Task 2 test `binary skill file round-trips`).
- An agent with no `icon`, an unknown icon, or no `color`: its card shows the `robot` shape with no color, never a build failure (Task 1 test `agent look falls back`).
- An empty gallery (no pack folders yet): the build passes and `/packs` shows an empty state (Task 2 test `loadGallery of empty folder`, Task 4 step).
- A contributor's stray `.DS_Store` or `Thumbs.db` in `pack/`: refused with a message naming that file, not the generic "not listed" sentence alone (Task 2 test `stray OS file named`).

---

### Task 0: Start from the pack code

The pack code is uncommitted in `.claude/worktrees/agent-packs-export-import-c64a87`. This plan cannot start until it is on a branch.

- [x] **Step 1:** Done: `claude/agent-packs-export-import-c64a87` (with release/0.2.0) fast-forwarded into this branch.
- [ ] **Step 2:** Verify: `ls zumi-bot-server/shared/src/agentPackReview.ts zumi-bot-server/backend/src/core/packs/zipFormat.ts` lists both; `npm test` passes.

### Task 1: Gallery model (pure)

**Files:**
- Create: `zumi-bot-site/src/gallery.ts`
- Test: `zumi-bot-site/tests/gallery.model.test.ts`

**Interfaces:**
- Produces:
  - `GALLERY_TAGS = ['coding','review','writing','research','automation','ops','data','personal'] as const`; `type GalleryTag`
  - `SLUG_RE`, `SLUG_MAX = 60`, `validSlug(s: string): boolean`
  - `interface GalleryMeta { author: string; tags: GalleryTag[]; added: string }`
  - `parseGalleryMeta(v: unknown): GalleryMeta | { error: string }` (author `^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$`)
  - `interface GalleryAgent { name: string; shape: BotShape; color: AgentColor | null }`
  - `agentLook(name: string, agentText: string): GalleryAgent` (via `parseAgent` from `@zumibot/shared/frontmatter`; icon not in `ICON_OPTIONS` → `'robot'`; color not in `COLOR_OPTIONS` → `null`)
  - `interface GalleryCard { slug; name; description; main: GalleryAgent; others: GalleryAgent[]; counts: { agents: number; skills: number; workflows: number; routines: number }; author; tags: GalleryTag[]; added; size: number; sha256: string }`
  - `interface GalleryPage { card: GalleryCard; review: PackReview }` (type import of `PackReview`)
  - `matchesCard(card: GalleryCard, query: string, tag: GalleryTag | null): boolean` (case-insensitive over name, description, agent names, author, tags)
  - `sortCards(cards: GalleryCard[]): GalleryCard[]` (newest `added` first, then name)
  - `readPackData(text: string): GalleryPage | null` (JSON parse of the page's data block; null on bad JSON or missing `card.slug`)
  - `GALLERY_TEXT = { warning, license, importSteps: string[] }` with the Global Constraints copy; `importSteps`: `['Download the .zumipack file.', 'In ZumiBot, open New → Import agent pack… and pick the file.', 'Read the review, make your picks, then Install.']`

- [ ] **Step 1: Write the failing tests:** `parseGalleryMeta` accepts `{author:'octo-cat',tags:['coding'],added:'2026-11-29'}`; refuses an extra key, 0 and 4 tags, a duplicate tag, an unknown tag, `added:'2026-02-30'`, author `'-x'`. `validSlug('code-reviewer')` true; `'Code'`, `'a--b'`, 61 chars false. `agent look falls back`: no icon → `robot`, `icon: banana` → `robot`, `color: teal` → `null`, `icon: cat` + `color: red` kept. `matchesCard` finds by agent name and tag, ignores case. `sortCards` order. `readPackData('{')` null.
- [ ] **Step 2:** Run `npx vitest run --project zumi-bot-site tests/gallery.model.test.ts`; expect FAIL (module missing).
- [ ] **Step 3:** Implement `src/gallery.ts` with the interfaces above (browser-safe: no `node:` imports, only type imports of pack code).
- [ ] **Step 4:** Re-run; expect PASS.

### Task 2: Pack loader and CI gate (Node)

**Files:**
- Create: `zumi-bot-site/src/galleryPack.ts`
- Modify: `zumi-bot-site/package.json` (devDependency `yaml` at the exact version `zumi-bot-server/shared/package.json` pins, since shared's parser needs it in the site's install)
- Test: `zumi-bot-site/tests/galleryPack.test.ts`

**Interfaces:**
- Consumes: Task 1 (`parseGalleryMeta`, `validSlug`, `agentLook`, `GalleryCard`, `GalleryPage`); `writeZip`, `readZip`, `PackError` (backend `core/packs/zipFormat.ts`), `assemblePack`, `PACK_TEXT` (`@zumibot/shared/agentPack`), `reviewOf` (`@zumibot/shared/agentPackReview`).
- Produces:
  - `class GalleryError extends Error { slug: string }` (message: `<slug>: <reason>`)
  - `interface LoadedPack extends GalleryPage { zip: Buffer }`
  - `loadGalleryPack(dir: string): LoadedPack` (folder name is the slug)
  - `loadGallery(root: string): LoadedPack[]` (`<root>/packs/*` sorted by slug; missing `packs/` → `[]`)
  - `scanText(file: string, text: string): string | null` (returns a kind, never the value)

- [ ] **Step 1: Write the failing tests** (packs built in a temp dir from a tiny valid fixture written by the test: one agent `helper`, one skill with `SKILL.md` and a PNG, empty workflows/routines):
  - valid pack loads: `card.slug`, `counts`, `size === zip.length`, `sha256` hex of zip, `review.name` equals manifest name;
  - zip equals importer read: `assemblePack(readZip(zip))` has no `error`, entries equal folder files byte for byte;
  - `binary skill file round-trips` (PNG bytes equal; no scan error);
  - refusals, each a `GalleryError` whose message holds the slug: bad slug folder `Bad_Name`; missing `gallery.json`; unknown key in it; file in `pack/` not in manifest; `stray OS file named` (`.DS_Store` → message contains `.DS_Store`); a symlink; an empty folder; manifest naming `zumi-bot` as an agent (review `blocked` or parse error); a review agent with `dropped` blocks; `scanText` hits for `ghp_` + 36 chars, `sk-ant-…`, `AKIA` + 16, `xoxb-…`, `-----BEGIN OPENSSH PRIVATE KEY-----`, a JWT `eyJ….eyJ….sig`, `/home/alice/`, `/Users/alice/`, `C:\Users\alice\`; no hit for `~/projects`, `{{pack:folder:f1}}`, `${vault:GH_TOKEN}`;
  - `loadGallery of empty folder` returns `[]`; duplicate slugs impossible by folder, but folder name ≠ slug rule tested via bad name.
- [ ] **Step 2:** Run `npx vitest run --project zumi-bot-site tests/galleryPack.test.ts`; expect FAIL.
- [ ] **Step 3:** Implement. Walk with `lstatSync`: symlink → refuse; directory with no entries → refuse; names joined with `/`, sorted. Exec flag from manifest `skills[].exec` mapped to its entry name (match the entry naming in `exportPack.ts`). Zip with `writeZip`, read back with `readZip` + `assemblePack`; a `PackError` or `{error}` becomes a `GalleryError` with the sentence, plus the offending file name when the cause is an unlisted file (diff folder files against manifest-listed entries first). `reviewOf(pack, { agentNames: [], reserved: [], skillNames: [], apiKeys: [], logins: [], chats: [] }, 'gallery')`; refuse any agent/skill/workflow/routine with `blocked` set or agent `dropped` non-empty. `scanText` on every entry that decodes as strict UTF-8.
- [ ] **Step 4:** Re-run; expect PASS. Run `npm run typecheck -w @zumibot/site`; expect no errors.

### Task 3: Vite plugin and pack page HTML

**Files:**
- Create: `zumi-bot-site/src/packPageHtml.ts`, `zumi-bot-site/src/galleryPlugin.ts`, `zumi-bot-site/src/virtual-gallery.d.ts`, `zumi-bot-site/templates/pack.html`
- Modify: `zumi-bot-site/vite.config.ts`, `zumi-bot-site/vercel.json`
- Test: `zumi-bot-site/tests/packPageHtml.test.ts`, `zumi-bot-site/tests/sitemap.test.ts`

**Interfaces:**
- Consumes: Task 2 `loadGallery`, `LoadedPack`; `pageUrl`, `sitemapXml` (`src/sitemap.ts`); `SITE` (`src/serverInstall.ts`).
- Produces:
  - `PACK_TOKENS = { title: '__PACK_TITLE__', description: '__PACK_DESCRIPTION__', url: '__PACK_URL__', data: '__PACK_DATA__' }`
  - `packUrl(slug: string): string` → `https://zumibot.run/packs/<slug>`
  - `packDataOf(html: string): string | null` (the text of the `#pack-data` block, for the prerender step)
  - `packPageHtml(template: string, page: GalleryPage): string` (HTML-escapes title/description into every token site; data JSON with `<`, `>`, `&`, U+2028, U+2029 as `\uXXXX`; throws when a token is missing from the template)
  - `galleryCardsPlugin(galleryRoot: string): Plugin` — virtual module `virtual:gallery-cards` (default export `GalleryCard[]`, sorted); used in BOTH build passes (the SSR pass renders `/packs` from it) and the dev server.
  - `galleryPagesPlugin(galleryRoot: string): Plugin & { urls(): string[] }` — client build only: emits `packs/<slug>.zumipack` assets, replaces the built `templates/pack.html` asset with one `packs/<slug>.html` per pack and deletes the template; dev server middleware serves `/packs/<slug>` (template through `transformIndexHtml`) and `/packs/<slug>.zumipack`.
  - `templates/pack.html`: like `sponsor.html` (same meta set, `og:image`, icons) with the tokens in `<title>`, `description`, `og:title`, `og:description`, `twitter:` tags, `og:url`, canonical; `<script type="application/json" id="pack-data">__PACK_DATA__</script>`; loads `/src/packMain.tsx`; a `<noscript>` with title and description.

- [ ] **Step 1: Write the failing tests:** `packPageHtml escapes script breakouts` (a review instruction `</script><script>alert(1)</script>` and a name `<b>x</b>`: output has exactly one `</script>` after the data block opener for that block, the title shows `&lt;b&gt;`, `readPackData(packDataOf(html))` equals the input page); `pageUrl('packs/x.html', html)` returns `packUrl('x')`; missing token throws; sitemap test: `sitemapXml` given home, sponsor, packs and two pack URLs lists all five.
- [ ] **Step 2:** Run `npx vitest run --project zumi-bot-site tests/packPageHtml.test.ts tests/sitemap.test.ts`; expect FAIL.
- [ ] **Step 3:** Implement `packPageHtml.ts`, then `galleryPlugin.ts`; in `vite.config.ts` add `templates/pack.html` as input `pack-template`, add `galleryCardsPlugin` to both passes and `galleryPagesPlugin` to the client pass only (root `../zumi-bot-gallery`), and pass `gallery.urls()` into the sitemap's URL list. Gallery errors throw from `buildStart` so the build fails. `vercel.json`: headers for `/packs/(.*).zumipack` → `Content-Type: application/zip`, `Content-Disposition: attachment`.
- [ ] **Step 4:** Re-run tests; expect PASS. Run `npm run build -w @zumibot/site` with the starter packs absent: build passes, `dist/sitemap.xml` lists `/packs`, no `dist/templates/`.

### Task 4: `/packs` index page and header link

**Files:**
- Create: `zumi-bot-site/packs.html`, `zumi-bot-site/src/packsMain.tsx`, `zumi-bot-site/src/PacksPage.tsx`, `zumi-bot-site/src/PackCard.tsx`
- Modify: `zumi-bot-site/src/siteLinks.ts`, `zumi-bot-site/src/Chrome.tsx`, `zumi-bot-site/src/styles.css`, `zumi-bot-site/src/prerender.tsx` (`'packs.html': PacksPage` in `PAGES`)
- Test: `zumi-bot-site/tests/siteLinks.test.ts`, `zumi-bot-site/tests/prerender.test.ts`

**Interfaces:**
- Consumes: `virtual:gallery-cards`, Task 1 `matchesCard`, `GALLERY_TAGS`, `GALLERY_TEXT`; `Bot`, `SiteHeader`, `SiteFooter`.
- Produces: `PACKS_PATH = '/packs'` in `siteLinks.ts`; `PackCard({ card }: { card: GalleryCard })` (reused by nothing else; link to `/packs/<slug>`).

- [ ] **Step 1: Write the failing test:** `siteLinks.test.ts`: header links include `{ href: '/packs', label: 'Packs' }`; `linkFor('/packs', false) === '/packs'`.
- [ ] **Step 2:** Run it; expect FAIL.
- [ ] **Step 3:** Implement. `packsMain.tsx` mirrors `sponsorMain.tsx` (`mount(PacksPage)`); search and tag state start empty so the prerender matches. `packs.html` copies `sponsor.html`'s head with title "Agent packs for ZumiBot", `og:url`/canonical `https://zumibot.run/packs`. Page: heading, the intro line from the spec sketch, search input and tag chips (`aria-pressed`), card grid, empty state "No packs yet. Be the first to share one." when there are no cards or no matches, then "Share yours": export from Agent Studio → unzip into `zumi-bot-gallery/packs/<slug>/pack/` → add `gallery.json` → open a pull request on the repo (link `GITHUB_URL`, home only) and the license copy. Header nav gets "Packs"; footer too; `aria-current` on `/packs` pages.
- [ ] **Step 4:** Run tests; PASS. In the browser preview at 1440, 1200, 1021, 901 and 320 px the header stays on one line; adjust the existing cast/nav breakpoints in `styles.css` if not.

### Task 5: `/packs/<slug>` page

**Files:**
- Create: `zumi-bot-site/src/packMain.tsx`, `zumi-bot-site/src/PackPage.tsx`, `zumi-bot-site/src/PackReviewView.tsx`
- Modify: `zumi-bot-site/src/styles.css`, `zumi-bot-site/src/prerender.tsx`, `zumi-bot-site/scripts/prerender.mjs`
- Test: `zumi-bot-site/tests/prerender.test.ts`

**Interfaces:**
- Consumes: Task 1 `readPackData`, `GALLERY_TEXT`; `CopyButton`; `PackReview` fields (`agents[].tools|commands|servers|hooks|plugins|instructions|otherKeys|acp|agui|memory|computerUse`, `skills[].files`, `workflows[]`/`routines[]` with `trigger`, `steps` (`http`, `prompt`, `system`), `rules`, `localNetwork`, `folders`; `keys`, `folders`, `httpKeys`, `chats`, `emailAccounts`).
- Produces: `PackPage({ page }: { page: GalleryPage })`; `renderPackPage(page: GalleryPage): string` in `prerender.tsx` (`renderToString(pageTree(() => <PackPage page={page} />))`).

- [ ] **Step 0: Write the failing test** in `prerender.test.ts`: `renderPackPage(fixturePage)` contains the pack name and the exact warning copy and no `<script`; a prompt `</script>` appears escaped.
- [ ] **Step 1:** Implement `packMain.tsx`: read `#pack-data` with `readPackData`; `mount` a component rendering `PackPage` with it, or "This pack could not be shown." with a link to `/packs` when null. Extend `scripts/prerender.mjs` to also fill every `dist/packs/*.html` with `fillRoot(file, html, renderPackPage(readPackData(packDataOf(html))))` (a pack page whose data does not parse fails the build).
- [ ] **Step 2:** Implement `PackPage`: back link, main agent `Bot`, name, Download button (`href=/packs/<slug>.zumipack`, `download`), description, `@author`, tags, size, sha256 with `CopyButton`, the warning box (exact copy), import steps, license line, then `PackReviewView`.
- [ ] **Step 3:** Implement `PackReviewView`: sections Agents, Skills, Workflows, Routines, "What you'll be asked for" (keys with sources, folders by hint, HTTP keys with `usedBy`, chats, email accounts), each item a `<details>`; hooks and servers show exact commands in `<code>`; executable skill files marked "runs as a program"; HTTP steps show method, URL, header names, body yes/no; step rules and local network listed as "off until you tick them". Wording follows the app's import dialog (`AgentPackImport*.tsx`).
- [ ] **Step 4:** Verify in the browser preview (dev middleware) with a starter pack: every section renders, a `</script>` prompt shows as text, no console errors, light and dark.

### Task 6: Gallery folder, starter packs, rebuild inputs

**Files:**
- Create: `zumi-bot-gallery/README.md`, `zumi-bot-gallery/packs/<3 slugs>/{gallery.json,pack/…}`, `zumi-bot-gallery/CLAUDE.md` (pointer to the updates doc), `.github/CODEOWNERS`
- Modify: `.gitattributes`, `zumi-bot-site/src/buildCheck.ts`
- Test: `zumi-bot-site/tests/gallery.test.ts`, `zumi-bot-site/tests/buildCheck.test.ts`

**Interfaces:**
- Consumes: Task 2 `loadGallery`.
- Produces: `SITE_INPUTS` adds `'../zumi-bot-gallery'` and every file in the import closure of `src/galleryPack.ts` outside the site.

- [ ] **Step 1: Write the failing tests:** `gallery.test.ts`: `loadGallery(<repo>/zumi-bot-gallery)` throws nothing and returns ≥ 3 packs (the CI gate). `buildCheck.test.ts`: walk the static imports of `src/galleryPack.ts` and `src/gallery.ts` (relative and `@zumibot/shared/*` → `zumi-bot-server/shared/src/*.ts`), recursively; every file outside `zumi-bot-site/` is covered by a `SITE_INPUTS` entry.
- [ ] **Step 2:** Run them; expect FAIL.
- [ ] **Step 3:** Add `zumi-bot-gallery/packs/** -text` to `.gitattributes`; `CODEOWNERS`: `/zumi-bot-gallery/ @MhdAljuboori`. README: the submit steps and license copy. Three starter packs with made-up content, no real names or paths: `code-reviewer` (agent + `review-checklist` skill), `release-notes` (agent + a workflow), `daily-digest` (agent + a routine). Make each by exporting from a dev ZumiBot (`npm run dev`, Agent Studio → Export pack…) and unzipping, or by hand until `loadGalleryPack` accepts it. Update `SITE_INPUTS`.
- [ ] **Step 4:** Run tests; PASS.

### Task 7: Docs and final check

**Files:**
- Modify: `docs/architecture/updates.md` (showcase: a "Pack gallery" paragraph), `zumi-bot-site/CLAUDE.md` (a quick rule: pages, loader as CI gate, never-skip, `SITE_INPUTS`), `docs/architecture/agent-packs.md` ("a gallery … not built" → pointer), `zumi-bot-docs` agent packs page (find packs, submit steps), `CHANGELOG.md` per its rules in `updates.md`.

- [ ] **Step 1:** Write the docs.
- [ ] **Step 2:** Run `npm run typecheck` and `npm test`; expect both clean (`repoDocs.test.ts` included).
- [ ] **Step 3:** Run `npm run build -w @zumibot/site`; check `dist/packs.html`, `dist/packs/<slug>.html` ×3, `dist/packs/<slug>.zumipack` ×3, `dist/sitemap.xml` lists 5+ URLs; read one zip back with a scratch script through `readZip` + `assemblePack`.
- [ ] **Step 4:** `vite preview` in the browser pane: `/packs` search and tags work, a pack page renders, Download fetches the zip, no CSP errors in the console. Note for the owner: on the first Vercel preview, confirm `/packs` (from `packs.html`) and `/packs/<slug>` both resolve under `cleanUrls`.

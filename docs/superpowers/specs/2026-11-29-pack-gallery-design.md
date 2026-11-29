# Agent pack gallery on zumibot.run

Status: draft for approval. Builds on agent packs (`docs/architecture/agent-packs.md`,
`docs/superpowers/specs/2026-11-28-agent-packs-design.md`, section "Gallery fit").

## Intent

Help ZumiBot grow: a visitor finds ready agents (with their skills, workflows and routines) on `zumibot.run/packs`,
downloads one as a `.zumipack`, and imports it through the app's own review screen. Pack authors share what they built
with a pull request. Each pack has its own page, so a pasted link unfurls with that pack's name and description and
search engines index it.

## Goals

- `/packs`: a grid of cards (name, description, main agent's icon and color, the other agents' icons, author, tags),
  with a text search and a tag filter, all client-side.
- `/packs/<slug>`: one static page per pack: header, Download button (`/packs/<slug>.zumipack`), how to import, and the
  full review the importer will see (agents with tools, commands, hooks and MCP servers with exact commands,
  instructions; skills with files and which run as programs; workflows and routines with their steps, prompts, HTTP
  URLs and step rules; the keys, folders, HTTP keys, chats and email accounts the importer will be asked to pick).
- Submission by pull request from anyone. CI checks the pack with the importer's own parser and limits. Nothing goes
  live until the owner merges.
- The site's build zips each pack folder with the app's own `writeZip`, then reads the zip back with the importer's
  `readZip` + `assemblePack`, so a pack the app would refuse is never published.

## Non-goals

- A `zumibot://import?url=` link or a desktop file association (a later project; if built it must still open the
  review screen).
- Accounts, ratings, download counts, comments, an in-app "Publish" button or an in-app gallery browser.
- Updating an installed pack, signing, author verification.

## Anti-goals (a failure even if it works)

- Anything that lets importing skip the app's review screen, or wording that implies a pack is safe, verified or
  endorsed. No "verified" badges. Every pack page says plainly that packs come from community members, that the checks
  cover the format and not the intent, and that the app shows the same review again before anything is written.
- A pack on the site that differs from the folder that was reviewed in the pull request.
- A secret or a personal home path published in a pack.
- The site making any network request at run time (the CSP stays `connect-src 'none'`).
- Linking into the repo's files from the site (the site's rule: only the repo's home page is linked).

## Constraints found in the project

- The pack code (`shared/src/agentPack*.ts`, `backend/src/core/packs/zipFormat.ts`) is not committed yet: it sits
  uncommitted in the `agent-packs-export-import` worktree. Building starts once that work is on a branch this one can
  start from.
- `zipFormat.ts` refuses directory entries, so `zip -r` packs are refused: the build must zip with `writeZip`.
  `writeZip` is deterministic (fixed timestamps), so the same folder always gives the same bytes.
- The manifest must list exactly the entries present, so gallery metadata cannot sit inside the pack folder.
- `src/buildCheck.ts` `SITE_INPUTS` skips builds when only files outside the site changed; shared is left out today
  because the site imports only types. The gallery build uses shared and backend code for real.
- Every root `*.html` is a page and must carry `og:url` and a matching canonical (`src/sitemap.ts`).
- Header must stay on one line at its current breakpoints (see updates doc, "Download and server scenes").
- `.gitattributes` normalizes text to LF; pack files should keep the exported bytes.

## Approaches

| | Approach | Trade-offs |
|---|---|---|
| **A (picked)** | Pack folders in this repo; a prebuild step validates, zips and reviews them; one generated HTML page per pack | More build code. Each pack link unfurls with its own card and is indexed: matters for growth. |
| B | Same prebuild, one `/packs` page with details opening in place (`#slug`) | Simpler; every shared link shows the generic gallery card and search sees one page. |
| — | Separate gallery repo or site | Rejected: duplicates the parser and zip writer, splits CI; the site already rebuilds on repo changes. |

Picked by the owner: A. Also decided by the owner: anyone may submit by pull request, CI checks, the owner merges;
packs live in this repo; a submitted pack is under the repo's license (MIT + Commons Clause), accepted by opening the
pull request. The README, the "Share yours" steps and every pack page say so; `gallery.json` has no license field.

## Design

### Repository layout

```
zumi-bot-gallery/
  README.md                 how to submit (export, unzip, add gallery.json, open a PR), license
  packs/
    <slug>/
      gallery.json          gallery-only metadata, never zipped
      pack/                 the unzipped .zumipack, byte for byte: manifest.json, agents/, skills/, workflows/, routines/
```

- `<slug>`: `^[a-z0-9]+(-[a-z0-9]+)*$`, at most 60 characters, unique; it names the page and the download.
- `gallery.json`: `{ "author": "<GitHub handle>", "tags": ["coding", ...], "added": "YYYY-MM-DD" }`. Tags from a fixed
  list in `src/gallery.ts` (builder's call on the list; start with something like coding, review, writing, research,
  automation, ops, data, personal), one to three per pack. Unknown keys refused. Name, description and agents come from
  the manifest only, so the card always matches what is installed.
- `.gitattributes`: `zumi-bot-gallery/packs/** -text`, so git never rewrites a pack file's bytes.
- `.github/CODEOWNERS`: `zumi-bot-gallery/` owned by the repo owner.

### Validation (one function, used by CI and the build)

`src/galleryPack.ts` (`loadGalleryPack(dir)`), run in Node:
1. Read `gallery.json` and check it (slug, author, tags, date).
2. Walk `pack/` (no symlinks, no empty folders, only regular files), build the entry list with POSIX names.
3. `writeZip` the entries (exec bit from the manifest's skill `exec` lists), then `readZip` + `assemblePack` the bytes:
   any `PACK_TEXT` error fails with the slug and the sentence.
4. No stage-time save checks: `packBlocks` needs server state (`InstallDeps`), and the app runs them at import anyway.
5. Secret and path scan over every text file: common token shapes (`ghp_`, `github_pat_`, `sk-ant-`, `sk-`, `AKIA`,
   `xox[abp]-`, `-----BEGIN ... PRIVATE KEY-----`, JWT-like `eyJ...`), and home paths (`/home/<name>/`,
   `/Users/<name>/`, `C:\Users\<name>\`) other than placeholders. A hit fails with file and kind, never the value.
6. `reviewOf(pack, emptyLocal, 'gallery')` gives the review model for the page.

Returns `{ slug, meta, manifest, review, zip, sha256 }`.

### Build

- `scripts/buildGallery.mjs` (added to `prebuild` after `fetchRelease.mjs`; no token, no network): loads every pack,
  writes `public/packs/<slug>.zumipack` and `src/gallery.json` (cards plus each pack's review, sha256 and zip size;
  git-ignored like `release.json`). Any invalid pack fails the build (CI already refused it, so a failure here is a
  bug, and Vercel keeps the previous deploy).
- `packs.html` (root, `og:url` `https://zumibot.run/packs`) renders the grid from `gallery.json`.
- Pack pages: a template entry outside the root (so the sitemap does not list it) is built by Vite; a plugin then
  writes `dist/packs/<slug>.html` per pack from it, with the pack's title, description, `og:url`/canonical
  `https://zumibot.run/packs/<slug>`, and a `<script type="application/json" id="pack-data">` holding that pack's card
  and review (escaped for `</script>`). `cleanUrls` serves it at `/packs/<slug>`. The page script reads the data block
  (not executed code, so the CSP holds). The sitemap gains these URLs.
- `SITE_INPUTS` gains `../zumi-bot-gallery` and only the shared and backend files the gallery build imports (their
  import closure), not all of `shared/src`, so ordinary app commits do not redeploy the site with its installers. A test
  computes that closure from the imports and fails when `SITE_INPUTS` misses a file.
- `src/galleryPack.ts` is the only site file that imports pack code, so an API change in the pack work touches one
  file.
- Link preview image: the site's `og-image.png` for every pack page in v1 (per-pack cards are a later nicety).
- `vercel.json`: `.zumipack` served as `application/zip` with `Content-Disposition: attachment`.

### Pages

```
/packs
  [header]
  Agent packs                                           [search…] [tag chips]
  Ready agents with their skills, workflows and routines. Download, then
  New → Import agent pack… in ZumiBot. You review everything before it installs.
  ┌───────────────┐ ┌───────────────┐ ┌───────────────┐
  │ (icon) Name   │ │ ...           │ │ ...           │
  │ description   │
  │ ●●● 3 agents · 2 skills · 1 workflow │
  │ @author  #coding #review │
  └───────────────┘
  Share yours: steps (export, unzip, gallery.json, PR) + repo home link
  [footer]

/packs/<slug>
  ← All packs
  (icon) Pack name                                  [Download .zumipack]
  description · @author · tags · size · sha256 (copy)
  ⚠ Community pack. ZumiBot checked its format, not its intent. Read what it
    does below; the app shows the same review again before installing.
  How to import: 1) Download 2) ZumiBot → New → Import agent pack… 3) Review, pick, Install
  What it installs        (review sections, collapsible like the app's)
    Agents · Skills · Workflows · Routines · What you'll be asked for
  [footer]
```

- Rendering of review sections mirrors the app's import dialog wording; the site cannot import frontend components
  (different app), so it has its own small components fed by the same `PackReview` model.
- Header: add a "Packs" link (`siteLinks.ts`, a real path, not an anchor); keep the one-line header (adjust the
  existing breakpoints if needed). Footer gets "Packs" too.
- The "Share yours" steps live on the site (the site never links into repo files); the docs site's agent packs page
  gets the same steps and a link to `/packs`.

### Starter packs

The gallery launches with 3 packs written for it (made-up, no real paths or names), so `/packs` is not empty: for
example a code reviewer with a review skill, a release-notes writer with a workflow, and a daily digest routine. The
owner reviews them in the same pull request as the code.

### Tests (site project, run by `test.yml` on every PR)

- `tests/gallery.test.ts`: every folder under `zumi-bot-gallery/packs/` passes `loadGalleryPack` (this is the CI gate
  for submissions), slugs unique, folder name equals slug.
- `tests/galleryPack.test.ts`: crafted bad folders in a temp dir: bad slug, unknown `gallery.json` key, unknown tag,
  extra file not in the manifest, a symlink, a secret shape, a home path, a reserved agent name (`zumi-bot`), a zip
  round trip that equals the importer's read.
- Template/plugin: generated page has matching `og:url` and canonical, escaped data block, sitemap lists every pack.
- `buildCheck.test.ts`: the new inputs.

### Docs

- `docs/architecture/updates.md` showcase part: a "Pack gallery" paragraph; `zumi-bot-site/CLAUDE.md`: a quick rule.
- `docs/architecture/agent-packs.md`: "a gallery ... not built" becomes a pointer.
- `zumi-bot-docs` agent packs page: where to find packs and how to submit.

### When the pack format or importer rules change

`tests/gallery.test.ts` runs on every PR, so a change that tightens `PACK_LIMITS`, the parser or the format fails in
that PR, and its author re-exports or fixes the gallery packs there. The build never skips a stale pack: what the site
offers is always something the current app accepts.

### Taking a pack down

Delete its folder in a commit; the next deploy drops the page and the zip. No deny list: a pack can only come back
through a pull request the owner merges.

## Calls made by the author (not the owner)

1. Metadata in `gallery.json` beside a `pack/` folder, not inside the pack.
2. Fixed tag list, one to three tags.
3. Exact bytes kept with `-text`; CODEOWNERS on the gallery folder.
4. Secret and home-path scan in the gallery check, on top of the exporter's own scrub.
5. Pack pages and `/packs` are prerendered with the site's existing prerender step (added in 0.2.0), like every page.
6. Three starter packs at launch.
7. Generic link-preview image in v1.
8. No stage-time save checks in the gallery (they need server state; the app runs them at import).
9. `SITE_INPUTS` lists the exact import closure, checked by a test.
10. A format change fixes gallery packs in the same PR; no skipping stale packs.
11. Takedown is deleting the folder; no deny list.

## Left to the builder

- Exact tag list, card layout and styling within the site's palette and components.
- How the template entry and the per-pack page plugin are wired in Vite.
- Whether stage-time save checks can run without server state.
- Search matching details (name, description, agent names, tags).

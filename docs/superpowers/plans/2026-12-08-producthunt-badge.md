# Product Hunt Badge & Links Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the official Dark/Light Product Hunt Featured badge and links to `README.md` and `zumi-bot-site` (`zumibot.run`), with matching CSP, JSON-LD, and tests.

**Architecture:** Centralize the Product Hunt URLs and badge metadata in `zumi-bot-site/src/siteLinks.ts`, render both Dark and Light `<img>` elements in `Hero.tsx` toggled purely via CSS (`prefers-color-scheme` + `:root[data-theme]`) so SSR/prerendering stays hydration-safe, link to Product Hunt in the shared `SiteFooter` and `jsonLd.ts`, allow `https://api.producthunt.com` in `zumi-bot-site/vercel.json`'s `img-src`, and add a `<picture>` theme-aware badge to the top of `README.md`.

**Tech Stack:** React 19, TypeScript, Vite, Vitest, CSS (`light-dark()` / `[data-theme]`), Markdown/HTML.

**Spec:** `docs/superpowers/specs/2026-12-08-producthunt-badge-design.md`

## Global Constraints

- Exact URLs and badge metadata:
  - `PRODUCT_HUNT_URL`: `https://www.producthunt.com/products/zumibot`
  - `PRODUCT_HUNT_BADGE_URL`: `https://www.producthunt.com/products/zumibot?embed=true&utm_source=badge-featured&utm_medium=badge&utm_campaign=badge-zumibot`
  - `PRODUCT_HUNT_BADGE_DARK`: `https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1336473&theme=dark&t=1796723148048`
  - `PRODUCT_HUNT_BADGE_LIGHT`: `https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1336473&theme=light&t=1796723159890`
  - `PRODUCT_HUNT_BADGE_ALT`: `ZumiBot - Chat with your Claude Code agents, alone or together | Product Hunt`
  - Dimensions: `width="250"` `height="54"`
- Do not touch `zumi-bot-docs` or `zumi-bot-server` / `zumi-bot-desktop`.
- `zumi-bot-site` is prerendered: never branch on `window` or `matchMedia` during initial render; theme switching for the badge must be pure CSS.
- Keep `zumi-bot-site/vercel.json` `img-src` scoped strictly to `'self' data: https://api.producthunt.com`.

## Review Focus

- CSS specificity on `.ph-badge` images: `.ph-badge img` must not override `.ph-badge-dark { display: none; }` or the dark/light media/attribute toggles (covered by CSS rule ordering and explicit `.ph-badge-light` / `.ph-badge-dark` rules).
- Hydration determinism: prerendered HTML for `index.html`, `sponsor.html`, and `packs.html` must render identically across runs with no inline `style` attributes and no `<script>` tags (pinned by `zumi-bot-site/tests/prerender.test.ts`).
- External link safety: every Product Hunt `<a>` has `target="_blank"` and `rel="noopener noreferrer"` (pinned by `zumi-bot-site/tests/prerender.test.ts`).
- JSON-LD URL allowlist: `zumi-bot-site/tests/jsonLd.test.ts` pins allowed origins in `softwareApplication()`, so adding `PRODUCT_HUNT_URL` to `sameAs` must update and verify that exact URL.
- CSP tightening: `zumi-bot-site/vercel.json` must allow `https://api.producthunt.com` only in `img-src`, leaving `script-src`, `connect-src`, and `frame-ancestors` untouched (pinned by a `vercel.json` test in `zumi-bot-site/tests/siteLinks.test.ts`).

---

### Task 1: Add Product Hunt constants, JSON-LD `sameAs`, and CSP allowlist

**Files:**
- Modify: `zumi-bot-site/src/siteLinks.ts`
- Modify: `zumi-bot-site/src/jsonLd.ts:6,30`
- Modify: `zumi-bot-site/vercel.json:27`
- Test: `zumi-bot-site/tests/siteLinks.test.ts`
- Test: `zumi-bot-site/tests/jsonLd.test.ts`

**Interfaces:**
- Produces in `zumi-bot-site/src/siteLinks.ts`:
  - `export const PRODUCT_HUNT_URL = 'https://www.producthunt.com/products/zumibot'`
  - `export const PRODUCT_HUNT_BADGE_URL = 'https://www.producthunt.com/products/zumibot?embed=true&utm_source=badge-featured&utm_medium=badge&utm_campaign=badge-zumibot'`
  - `export const PRODUCT_HUNT_BADGE_DARK = 'https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1336473&theme=dark&t=1796723148048'`
  - `export const PRODUCT_HUNT_BADGE_LIGHT = 'https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1336473&theme=light&t=1796723159890'`
  - `export const PRODUCT_HUNT_BADGE_ALT = 'ZumiBot - Chat with your Claude Code agents, alone or together | Product Hunt'`

- [ ] **Step 1: Write the failing tests**

In `zumi-bot-site/tests/jsonLd.test.ts`, update `softwareApplication` tests to assert `sameAs` includes `https://www.producthunt.com/products/zumibot` and that every URL in `softwareApplication('x', null)` matches the allowed set (`zumibot.run/`, `docs.zumibot.run`, `github.com/MhdAljuboori/ZumiBot`, `www.producthunt.com/products/zumibot`, `schema.org`).

In `zumi-bot-site/tests/siteLinks.test.ts`, add tests asserting:
- `PRODUCT_HUNT_URL`, `PRODUCT_HUNT_BADGE_URL`, `PRODUCT_HUNT_BADGE_DARK`, `PRODUCT_HUNT_BADGE_LIGHT`, `PRODUCT_HUNT_BADGE_ALT` match the spec's exact strings.
- `zumi-bot-site/vercel.json`'s `Content-Security-Policy` header has `img-src 'self' data: https://api.producthunt.com;` and keeps `script-src 'self';` and `connect-src 'none';`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/jsonLd.test.ts tests/siteLinks.test.ts` (from `zumi-bot-site`)
Expected: FAIL because the constants, `sameAs` entry, and `vercel.json` `img-src` entry do not exist yet.

- [ ] **Step 3: Implement constants, JSON-LD `sameAs`, and CSP update**

- Export `PRODUCT_HUNT_URL`, `PRODUCT_HUNT_BADGE_URL`, `PRODUCT_HUNT_BADGE_DARK`, `PRODUCT_HUNT_BADGE_LIGHT`, and `PRODUCT_HUNT_BADGE_ALT` in `zumi-bot-site/src/siteLinks.ts`.
- Import `PRODUCT_HUNT_URL` in `zumi-bot-site/src/jsonLd.ts` and set `sameAs: [GITHUB_URL, PRODUCT_HUNT_URL]`.
- Update `img-src` in `zumi-bot-site/vercel.json` from `img-src 'self' data:;` to `img-src 'self' data: https://api.producthunt.com;`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run tests/jsonLd.test.ts tests/siteLinks.test.ts` (from `zumi-bot-site`)
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add zumi-bot-site/src/siteLinks.ts zumi-bot-site/src/jsonLd.ts zumi-bot-site/vercel.json zumi-bot-site/tests/siteLinks.test.ts zumi-bot-site/tests/jsonLd.test.ts
git commit -m "feat(site): add Product Hunt constants, JSON-LD sameAs, and CSP img-src"
```

---

### Task 2: Render the theme-aware badge in Hero and footer link in Chrome

**Files:**
- Modify: `zumi-bot-site/src/scenes/Hero.tsx:6,317-330`
- Modify: `zumi-bot-site/src/Chrome.tsx:4,137-145`
- Modify: `zumi-bot-site/src/styles.css:651-676`
- Test: `zumi-bot-site/tests/prerender.test.ts`

**Interfaces:**
- Consumes from `zumi-bot-site/src/siteLinks.ts`: `PRODUCT_HUNT_URL`, `PRODUCT_HUNT_BADGE_URL`, `PRODUCT_HUNT_BADGE_DARK`, `PRODUCT_HUNT_BADGE_LIGHT`, `PRODUCT_HUNT_BADGE_ALT`.

- [ ] **Step 1: Write the failing tests**

In `zumi-bot-site/tests/prerender.test.ts`, add assertions:
- In the `home` test (or a dedicated test in `prerendered pages`): `renderPage('index.html')` contains `<a class="ph-badge" href="https://www.producthunt.com/products/zumibot?embed=true&amp;utm_source=badge-featured&amp;utm_medium=badge&amp;utm_campaign=badge-zumibot" target="_blank" rel="noopener noreferrer">` with both `ph-badge-light` and `ph-badge-dark` `<img>` tags using the exact `src`, `alt`, `width="250"`, and `height="54"`.
- Every root page (`index.html`, `sponsor.html`, `packs.html`) contains the footer link `<a href="https://www.producthunt.com/products/zumibot" target="_blank" rel="noopener noreferrer">Product Hunt</a>`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run tests/prerender.test.ts` (from `zumi-bot-site`)
Expected: FAIL because neither the hero badge nor the footer link is rendered yet.

- [ ] **Step 3: Implement Hero badge, footer link, and CSS theme toggle**

- In `zumi-bot-site/src/scenes/Hero.tsx`, below `<p className="hero-trust ...">` inside `.hero-copy`, render:
  `<a className="ph-badge" href={PRODUCT_HUNT_BADGE_URL} target="_blank" rel="noopener noreferrer">` containing both `<img className="ph-badge-light" src={PRODUCT_HUNT_BADGE_LIGHT} alt={PRODUCT_HUNT_BADGE_ALT} width={250} height={54} />` and `<img className="ph-badge-dark" src={PRODUCT_HUNT_BADGE_DARK} alt={PRODUCT_HUNT_BADGE_ALT} width={250} height={54} />`.
- In `zumi-bot-site/src/Chrome.tsx`, add `<a href={PRODUCT_HUNT_URL} target="_blank" rel="noopener noreferrer">Product Hunt</a>` inside `SiteFooter`'s `.foot-links` nav (between `Sponsor` and `CONTACT_EMAIL`).
- In `zumi-bot-site/src/styles.css` (right after `.hero-trust`), add `.ph-badge`, `.ph-badge img`, `.ph-badge-light`, `.ph-badge-dark`, `@media (prefers-color-scheme: dark)` (`:root:not([data-theme='light'])`), and `:root[data-theme='dark']` rules so light shows by default, dark shows when system is dark (unless forced light) or when `data-theme="dark"` is set, and `.ph-badge img` does not set `display` (avoiding specificity clash).

- [ ] **Step 4: Run all site tests and build**

Run: `npx vitest run zumi-bot-site/tests && npm run build -w @zumibot/site` (from repo root)
Expected: All tests pass and Vite + prerender build succeeds cleanly.

- [ ] **Step 5: Commit**

```bash
git add zumi-bot-site/src/scenes/Hero.tsx zumi-bot-site/src/Chrome.tsx zumi-bot-site/src/styles.css zumi-bot-site/tests/prerender.test.ts
git commit -m "feat(site): add theme-aware Product Hunt badge in hero and footer link"
```

---

### Task 3: Add theme-aware Product Hunt badge to `README.md`

**Files:**
- Modify: `README.md:1-5`

**Interfaces:**
- None (standalone Markdown/HTML at top of `README.md`).

- [ ] **Step 1: Add the `<picture>` badge directly under `# ZumiBot` in `README.md`**

Insert right below `# ZumiBot` (separated by blank lines):

```html
<a href="https://www.producthunt.com/products/zumibot?embed=true&amp;utm_source=badge-featured&amp;utm_medium=badge&amp;utm_campaign=badge-zumibot" target="_blank" rel="noopener noreferrer">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1336473&amp;theme=dark&amp;t=1796723148048" />
    <img alt="ZumiBot - Chat with your Claude Code agents, alone or together | Product Hunt" width="250" height="54" src="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1336473&amp;theme=light&amp;t=1796723159890" />
  </picture>
</a>
```

- [ ] **Step 2: Verify formatting and full checks**

Run: `npx vitest run zumi-bot-site/tests && npm run build -w @zumibot/site` and `git diff README.md`
Expected: `README.md` renders valid HTML with exact URLs/alt/dimensions, and site tests/build pass.

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs: add theme-aware Product Hunt badge to README"
```

# Product Hunt Badge & Links Design

**Date:** 2026-12-08
**Status:** Approved

## Intent & Why

Surface ZumiBot's Product Hunt launch page (`https://www.producthunt.com/products/zumibot`) across the project's public touchpoints using the official Dark and Light Featured badges so visitors on GitHub and `zumibot.run` can discover and support the launch.

## Goals, Non-Goals, Anti-Goals

- **Goals:**
  - Show the official theme-aware (Dark/Light) Product Hunt Featured badge at the top of `README.md` and in the `zumibot.run` hero section.
  - Link to Product Hunt from the shared `zumibot.run` footer (covering `/`, `/packs`, and `/sponsor`) and include the canonical Product Hunt URL in the home page's `SoftwareApplication` JSON-LD `sameAs`.
  - Allow `https://api.producthunt.com` in `zumi-bot-site/vercel.json`'s `img-src` CSP so the live SVG badge loads.
- **Non-Goals:**
  - Adding the badge or external links to `zumi-bot-docs` (preserves its zero-third-party-origin CSP) or inside the self-hosted app (`zumi-bot-server` / `zumi-bot-desktop`).
- **Anti-Goals:**
  - Breaking SSR/prerender hydration on `zumibot.run` by branching on `matchMedia` or `data-theme` during React's initial render.
  - Opening `img-src` more broadly than `https://api.producthunt.com`.

## Constraints

- Exact embed URLs and attributes from the user's snippets:
  - Canonical page URL: `https://www.producthunt.com/products/zumibot`
  - Badge link URL: `https://www.producthunt.com/products/zumibot?embed=true&utm_source=badge-featured&utm_medium=badge&utm_campaign=badge-zumibot`
  - Dark badge image: `https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1336473&theme=dark&t=1796723148048`
  - Light badge image: `https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1336473&theme=light&t=1796723159890`
  - Alt text: `ZumiBot - Chat with your Claude Code agents, alone or together | Product Hunt`
  - Dimensions: `width="250" height="54"`
- `zumi-bot-site` is prerendered; theme switching for the badge must be pure CSS (`prefers-color-scheme` + `:root[data-theme]`).
- `README.md` uses GitHub-supported `<picture>` with `<source media="(prefers-color-scheme: dark)">`.

## Approaches Considered

1. **Live official Product Hunt SVG embed (chosen):** Render the official `api.producthunt.com` SVG URLs in `README.md` and `Hero.tsx`, and allow `https://api.producthunt.com` in `zumi-bot-site/vercel.json`'s `img-src`. Keeps the upvote count live and matches the provided snippets.
2. **Self-hosted static SVG copy:** Keeps `img-src 'self' data:` unchanged, but freezes the upvote count and drifts from the official widget.

## Decisions & Scope Left to Builder

- **Decided:**
  - `README.md`: `<picture>` badge directly under `# ZumiBot`.
  - `zumi-bot-site/src/siteLinks.ts`: Export Product Hunt URL constants (`PRODUCT_HUNT_URL`, `PRODUCT_HUNT_BADGE_URL`, `PRODUCT_HUNT_BADGE_DARK`, `PRODUCT_HUNT_BADGE_LIGHT`, `PRODUCT_HUNT_BADGE_ALT`).
  - `zumi-bot-site/src/scenes/Hero.tsx` + `styles.css`: Theme-aware badge below `.hero-trust` inside `.hero-copy`, toggled purely via CSS.
  - `zumi-bot-site/src/Chrome.tsx`: `Product Hunt` link in `SiteFooter` (`target="_blank" rel="noopener noreferrer"`).
  - `zumi-bot-site/src/jsonLd.ts`: Add `PRODUCT_HUNT_URL` to `sameAs`.
  - `zumi-bot-site/vercel.json`: Update `img-src` to `'self' data: https://api.producthunt.com`.
- **Left to builder:** Exact spacing tweaks in `.ph-badge` and test structure matching existing Vitest conventions in `zumi-bot-site/tests/`.

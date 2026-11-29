---
name: content-studio-refresh
description: Method used by the Content Studio team to decide whether an existing article should be refreshed, rewritten, merged and redirected, or pruned, and to carry out a refresh with a change log. Load only when a Content Studio agent or the user asks for it by name.
---

# Content Studio refresh

Old content is cheaper to fix than new content is to rank. Decide first, then work.

## 1. Gather
Read the article (file or fetched URL), its published and updated dates, its main query, and the strategist's audit if one exists. Ask the user for a Search Console export of the page (queries, position, clicks, CTR over the last 3–6 months versus the period before) if they can give one; without it, say the decision is based on content only.

## 2. Decide
| Signal | Action |
|---|---|
| Ranks around positions 5–20, intent unchanged, content mostly right | **Refresh**: update facts, add missing sections, improve title and intro |
| Clicks falling, stats or screenshots stale, competitors fresher | **Refresh** |
| Intent shifted (results now show a different format or angle) | **Rewrite** on the same URL |
| Two or more pages on the site target the same query | **Merge** into the strongest URL and **redirect** the others (the user or developer sets the redirect) |
| No traffic, no links, no business value, not fixable | **Prune**: remove or noindex (the user decides) |
| Performing well and accurate | **Leave it**: say so |

## 3. Refresh or rewrite
- Keep the URL and slug. Keep sections that still work and answer the query.
- Update every number, date, price, screenshot note and product detail; re-check sources and mark `[NEEDS SOURCE]` where a source no longer supports the claim.
- Add what the current top results answer that this page does not; add first-hand material or mark where it belongs.
- Cut sections that no longer earn their place; fix internal links (to and from the page).
- Improve title tag, meta and intro if CTR is low.
- Change the updated date only for a substantive update, never for a cosmetic one.

## 4. Change log
Write `refresh-notes.md` next to the article: decision and why; each change (what, why, source); what was kept; what still needs the user (placeholders, redirects, first-hand material); a measure line (what to check in Search Console at 2, 6 and 12 weeks).

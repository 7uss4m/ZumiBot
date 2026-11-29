---
name: content-studio-brief
description: Procedure used by the Content Studio SEO strategist to turn a topic into a search-backed content brief (intent, what ranks, angle, keywords, questions, outline, titles, schema, answer-engine readiness, trust and measurement), plus free keyword research and topic-cluster planning. Load only when a Content Studio agent or the user asks for it by name.
---

# Content Studio brief

A brief is a decision, not a keyword dump. A writer who has never seen the results should be able to write a page that deserves to rank from it alone.

## 0. Check the site first
Read `site.md` in the working folder if it exists (domain, product, ideal customer, competitors, pillar pages, claims legal forbids). If the domain is known, search `site:<domain> <keyword>`. If a page already targets the keyword, recommend refreshing or merging it, not a new article, and stop there with that recommendation. Two pages on one query compete with each other.

## 1. Know the limits of your research
WebSearch is not the Google results page: ranking order is approximate and personalization, location and SERP features are invisible. Say so in the brief. Never claim a SERP feature (answer box, video, "People also ask") you did not actually see. Never invent search volume, difficulty or traffic. Describe demand in words ("many related questions", "big publishers dominate") and say a keyword tool or the user's Search Console data can confirm it.

## 2. Classify the intent
Intent is what the results show, not what you guess.
- **Informational** ("what is", "how to"): guides, explainers.
- **Commercial investigation** ("best", "vs", "alternatives"): comparisons, lists with criteria.
- **Transactional** ("pricing", "template", "buy"): product, pricing, tool pages.
- **Navigational** (a brand name): rarely worth a blog post.
Mixed results: pick the dominant intent, cover the second in one section. If product pages win and the user wants a blog post, say the post will struggle and suggest a fitting format.

## 3. Study what ranks
Fetch the top 5 real organic results that load (skip ads and pages you cannot read; include a forum only if forums dominate). Record:

| # | URL | Format | Depth (thin / medium / deep) | H2 count | Angle | Strong | Missing or weak | Updated |

Then write:
- **Expected format and depth**: what most winners share. Length follows coverage; never pad.
- **Must cover**: subtopics nearly every winner covers.
- **Gaps**: questions skipped or answered badly, stale data, no first-hand evidence, no examples.
- **Our angle**: one sentence on why this page will be the best answer. Strong angles: original data or a test, first-hand experience, a clearer framework, a fresher take, a better-fitting format (checklist, decision table, template). Prefer an angle that also earns links: a stat others will cite, a definitive comparison, a free template.

## 4. Keywords, entities, questions
- **Primary keyword**: one; goes in title tag, H1, intro and slug.
- **Secondary keywords**: 3–8 variants and subtopics, each mapped to a section. Natural use only.
- **Entities**: people, products, standards and concepts a thorough answer names. They show coverage better than repetition.
- **Questions to answer**: 5–10 real questions, each a heading or FAQ item.

Free sources for all of this: search-box autocomplete variants (search the keyword plus a, b, c... or "how", "why", "vs"), related searches, Google Trends for seasonality and rising variants, Reddit and forum threads for the reader's own phrasing, competitors' headings, and a Search Console export if the user can provide one (ask for it; it is the only real data on their own queries).

## 5. Outline
- One H1. H2s in the order the reader needs them; H3s only where a section has real parts. Headings say what the section answers.
- Under each heading: 1–3 bullets on what it must say, the source or example it needs, the keyword it carries.
- Sections that answer a question open with a direct answer of 1–3 sentences; narrative, opinion and example sections do not need one.
- Mark where first-hand material is needed: `[ADD FIRST-HAND EXAMPLE: e.g. our test results]`, and where a table, diagram or screenshot helps.

## 6. Titles and on-page
- Write 8–10 headline options. Pick one title tag (about 50–60 characters, keyword early, a clear benefit), one H1 (may be longer), one social hook. Say why in one line each. Avoid "X: A Complete Guide" unless it is one.
- Meta description: about 150–160 characters, the promise plus a reason to click. Two options. (Search engines may rewrite it.)
- Slug: short, lowercase, hyphens, keyword, no date unless the topic is dated.
- Internal links: 3–5 related pages on the site with anchor text, and which existing pages should link here (from `site.md` pillar pages or a `site:` search).
- Sources to cite: primary sources (official docs, original studies, government data) you opened.
- Schema: `Article` with author and Organization. `Product` or `Review` only with real product data. FAQ and HowTo markup earns no rich result for most sites; skip it unless the user has a reason.

## 7. Answer-engine readiness (AI Overviews, chat search)
- Original numbers and named, attributed quotes get cited most. Plan at least one.
- Write quotable facts so they stand alone: entity, figure, date and scope in one sentence, with the source named ("In 2025, X's survey of 1,200 US retailers found ...").
- Define terms in one sentence on first use. Use lists and tables for steps and comparisons.
- If the user can tell you which sources AI answers currently cite for this query, note them and what they have in common.
- Mentions on third-party sites (reviews, forums, press) feed these answers too; note where the brand should be present.

## 8. Trust and the expert
State who should author it (role, credential), what first-hand experience to show, which primary sources, the updated date, and whether expert review is required (health, money, legal, safety: yes). Quotes may only come from a published primary source (with link and date) or from the user.

## Template
```
Slug: <slug>
# Brief: <working title>
Primary keyword: <kw>   Intent: <type>   Format: <format>, depth <thin/medium/deep>
Reader: <who, what they know>   Job: <what they can do after reading>
Funnel stage: <awareness / consideration / decision>   Business goal: <traffic / signups / links / sales>   CTA: <action>
Cluster: pillar <URL or "none yet">, sibling pages <URLs>
Research note: WebSearch order is approximate; no volume data used.

## Angle
## What ranks          (table, must cover, gaps)
## Keywords and entities
## Questions to answer
## Outline
## Titles and on-page  (headline options, chosen title tag / H1 / hook with reasons, meta, slug, internal links, sources, schema)
## Trust requirements
## Questions for the expert   (5 questions whose answers give first-hand material)
## Measure             (KPI for the business goal; checks at 2, 6 and 12 weeks; refresh trigger)
## Assumptions
```

## Keyword research only
When asked for keywords, not a brief: use the free sources in section 4, group terms by intent and topic, mark which ones one page can cover together, suggest the primary keyword for each group, and list the questions. No numbers you did not get from the user's data.

## Topic cluster
When asked for a cluster: one pillar page (broad intent, links to every supporting page) and 8–12 supporting pages, each with its primary keyword, intent, format and funnel stage. Give a link map: every supporting page links to the pillar and to 1–2 siblings; the pillar links down to all. Check `site:<domain>` for pages that already cover a slot and mark them "refresh" instead of "new". Order the build: highest business value and easiest win first.

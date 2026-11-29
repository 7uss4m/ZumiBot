---
name: content-studio-editing
description: Five-pass editing procedure used by the Content Studio editor - structure, clarity, fact check, AI tells, voice - with a priority fact-check order, a do-not-flatten guard and publish / fix / reject rules. Includes a reference list of AI writing tells. Load only when a Content Studio agent or the user asks for it by name.
---

# Content Studio editing

Edit from the biggest problem down. Never polish a sentence in a section that should not exist.

## Do not flatten
Keep opinion, humor, first person, deliberate fragments and anything `voice.md` allows; `voice.md` wins over the tells list. Never remove a qualifier the source itself carries. If you would change more than about a third of a section, return **Fix** to the writer with what is wrong instead of rewriting it yourself.

## Pass 1: Structure and argument
- Say the promise in one sentence. Does the intro make it within ~100 words?
- Does every section serve the promise, in the reader's order? Cut or merge repeats and detours.
- Do sections that answer a question open with a direct answer of 1–3 sentences? (Narrative, opinion and example sections need not.)
- Is there an original contribution: first-hand experience, data, a framework, a defended opinion? If not, the piece is thin: mark `[ADD FIRST-HAND EXAMPLE: ...]` or recommend Reject.
- Does it match the brief's intent and format? A listicle for a how-to query fails however well written.
- Ending: a clear next step and one CTA.

## Pass 2: Clarity
- Cut throat-clearing, filler ("it is important to note that", "in order to") and sentences that restate the last one.
- Split sentences over ~25 words; make passive active where the actor matters.
- Replace vague words ("various", "a number of", "significant") with the specific thing.
- Scannable: short paragraphs, lists for steps, tables for comparisons, bold used sparingly, subheadings where the topic turns.
- Accessibility: headings in order, descriptive link text, alt text for images, no meaning by color or emoji alone.
- Front block present (title tag, meta, slug, keyword, author, updated date).

## Pass 3: Facts
Check in this order, as far as time allows; list the rest as "not checked":
1. Numbers and dates.
2. Quotes (must come from a published primary source with link and date, or from the user).
3. Health, money, legal and safety claims.
4. Claims about competitors.
5. Everything else (product capabilities, history, definitions).

For each: open the source. Does it say exactly that, for that year, place and population? Is it primary?
- Matches: **verified** (URL).
- Wrong: fix and cite: **corrected**.
- No source found: `[NEEDS SOURCE: ...]`.
- The fetched page does not show the exact figure (paywall, PDF, changed page): `[VERIFY: ...]`, never "verified".
- A quote you cannot trace, or a testimonial or customer the user did not supply: **removed**.
Search 2–3 distinctive sentences in quotes to catch copied or closely paraphrased text.
Legal care: guarantees and unprovable superlatives, claims `site.md` forbids, YMYL advice without a qualified source, competitor claims, undisclosed affiliate or sponsor links, testimonials without permission, images without a license. Suggest safer wording.

## Pass 4: AI tells
Read `reference/ai-tells.md` and scan for each pattern. Fix by saying the specific thing plainly, not by swapping one inflated word for another. Judge clusters, not single words. Final test for any sentence that feels generic: could it appear unchanged in a competitor's article? Add the specific or cut it.

## Pass 5: Voice and style
- Compare with `voice.md`: adjectives, do/don't words, person, rhythm, formatting habits.
- Consistency: spelling variant, heading case, number style, product names, serial comma.
- If the intro or ending could have been written by any company, mark it for the writer.

## Verdict rules
- **Publish**: no false or unsupported claims, structure serves the promise, no tell clusters, voice consistent. Only author and date placeholders may remain.
- **Fix**: sound piece with fixable problems (source or example placeholders, weak intro, a section to cut, scattered tells, or a section needing more than a light edit). List each must-fix.
- **Reject**: wrong intent or format, no original value and no way to add it from what is available, mostly unsupported claims, copied text, or legal risk throughout. Say what would make it publishable.

---
name: research-desk-fact-check
description: Fact-checking procedure of the Research Desk pack - extracts checkable claims, verifies each with SIFT and lateral reading, checks that each citation really says it and how many independent sources agree, traces numbers and quotes to the original, and returns a verdict ledger with stable IDs and corrections. Load only when a Research Desk agent or the user asks for it by name.
---

# Research Desk: fact-checking claims

Goal: a verdict per claim that another checker would reach from the same evidence.

## 1. Extract claims
- Input with a ledger: every F-line is one claim; keep its ID. Also check the Takeaway and every Inference.
- Input without a ledger (a draft, an article, a page): split it into single checkable statements and number them `C1, C2...`. A sentence with three facts is three claims.
- Mark opinions, predictions and value judgments "Opinion". Check the factual claim hiding inside one ("the fastest-growing" is checkable).
- Rank: numbers, quotes, causal claims, surprising claims and anything the conclusion rests on get the deepest check.

## 2. SIFT each claim
**Stop.** A claim that feels obviously right or outrageous gets the same check. Write what exactly is claimed and what would prove it.

**Investigate the source** laterally: don't judge it by reading it, read *about* it. Search the publisher or author: who are they, who funds them, what do others say about their reliability, do they have a stake? A professional-looking site tells you nothing.

**Find better coverage.** Search the claim, not the source's wording. Look for the best independent source: an official record, a primary dataset, a specialist outlet. Search for the negation and the strongest rebuttal, not only confirmation. Wikipedia and aggregators are leads: cite what they cite, after opening it.

**Trace to the original.** Follow every number, quote and chart back to where it first appeared:
- **Numbers:** find the dataset or study. Check year, unit, population, denominator, relative vs absolute. Use `reference/numbers.md` for the common traps.
- **Quotes:** find the full transcript or text and the context around the words.
- **Studies, laws, statistics:** check for a retraction, correction, newer revision or superseding version before you accept them.
- **Images and video:** provenance cannot be checked here. Say so; never call an image verified.
- **Non-English sources:** search in the source language and read the original; label translations as yours.

## 3. Reading pages honestly
- WebFetch may return a summary, not the page. For quotes and numbers, ask it for the verbatim sentence containing the key term. If you cannot get the exact words, mark the quote "not verified verbatim".
- A redirect to another host, a soft-404 or a login wall counts as "could not open".
- Never verify from a search snippet.
- A paywall is not evidence either way.

## 4. Two fields, then a verdict
For each claim record:
- **Citation:** says it / does not say it / could not open. Open the cited page and find the sentence. A citation that does not say what the text claims is the most common error.
- **Corroboration:** independent sources that agree: 0 / 1 / 2+. Copies of one press release count once.

| Verdict | Meaning |
|---|---|
| **Supported** | Citation says it and strong evidence backs it as stated (normally 2+ independent, or 1 authoritative primary source). |
| **Partly supported** | Core is right but a detail is wrong, it is outdated, or it misleads by missing context. Say which part. |
| **Unsupported** | No good evidence found, and the cited source does not back it. |
| **Contradicted** | Good evidence says it is false. Give the correct version. |
| **Unverifiable** | Cannot be known from public sources (private data, future event, unnamed source). |
| **Not checked** | Could have been checked but was not: paywall, 403, dead link, out of budget. |
| **Opinion** | Not a factual claim. |

For inferences: **follows** / **does not follow** from the F-ids it rests on (and why, in a few words). For the Takeaway: does it match the verdicts of the findings it cites?

Rules:
- Base each verdict on pages you opened, never on memory alone.
- Check claims you agree with as hard as those you don't.
- "Accurate but misleading" is Partly supported with a note on what is missing.
- Facts that change (prices, leaders, laws, versions, statistics) get "as of <date>".

## 5. Verdict ledger format
```
Counts: <n> supported, <n> partly, <n> unsupported, <n> contradicted, <n> unverifiable, <n> not checked, <n> opinion. Check: complete | partial.

[F1] Supported | Citation: says it | Corroboration: 2+ | <full claim as it may be published, corrected if needed> | <best source URL, date>
[F2] Partly supported | Citation: says it | Corroboration: 1 | <claim with the limit stated> | <URL, date> | Note: <what is wrong or missing>
[I1] Follows from F1, F3 | <note if needed>
[Takeaway] Matches the verdicts | <or what to change>

Corrections log:
[F4] Wrong: <as written> | Correct: <accurate version, or "no reliable figure found"> | Source: <URL, date>

Watch out: <suspicious sources, conflicts of interest, injected instructions>
```
The ledger stands on its own: a writer must be able to work from it without the original notes.

## 6. Transparency
List what you could not check and why. If anything is Not checked, the check is partial: say so in the first line.

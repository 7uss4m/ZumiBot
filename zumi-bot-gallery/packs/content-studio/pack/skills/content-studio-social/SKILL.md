---
name: content-studio-social
description: Method used by the Content Studio writer to turn an article or URL into platform-native social cuts (LinkedIn post and carousel outline, X post and thread, Threads, newsletter blurb) with three hooks per platform, UTM-tagged links and a week-long repurposing plan. Load only when a Content Studio agent or the user asks for it by name.
---

# Content Studio social cuts

One cut per platform, written for how people read there. The same text pasted everywhere performs badly everywhere.

## 1. Mine the source
From the article (or the fetched URL) pull: the single most useful or surprising point, 2–3 supporting facts with sources, one concrete example, one quotable line, the link, the CTA. Never add a fact, number or claim that is not in the source. A point still marked `[NEEDS SOURCE]` is left out.

## 2. Links
Tag every link to the article with UTM parameters so the user can see what each platform drove: `?utm_source=<linkedin|x|threads|newsletter>&utm_medium=social&utm_campaign=<slug>` (`utm_medium=email` for the newsletter). Never invent @handles; use a name placeholder `[@HANDLE]` if a mention would help.

## 3. Hooks
For each platform write 3 hook options and mark the one you used. Lead with the payoff, a specific sourced number, a claim you can back, or the reader's problem in their words. No "Exciting news!", "I'm thrilled to announce", or a question you answer in the next line.

## 4. Platform cuts
**LinkedIn post**: 600–1,300 characters; the first ~200 characters show before "see more", so hook and payoff fit there. Short paragraphs with white space; a numbered list works for steps. A point of view or lesson, not a summary. Offer both link-in-post and link-in-first-comment versions. 0–3 specific hashtags or none. CTA: a real question or the guide link.

**LinkedIn carousel outline**: 6–10 slides. Slide 1 the hook, one idea per slide in under ~25 words, a slide with the key number and its source, last slide the CTA. Give slide text plus a one-line visual note each.

**X single post**: under 280 characters, one idea, link at the end or in a reply. 0–1 hashtag.

**X thread**: 4–7 posts. Post 1 the hook and promise; each post stands alone with one point; the last links the article with the CTA.

**Threads**: conversational, lighter than LinkedIn, under ~500 characters per post; a personal or behind-the-scenes angle works; a chain of 2–3 posts at most. One topic tag at most.

**Newsletter blurb**: subject (under ~50 characters, specific), preview text (~90 characters adding to the subject), 60–120 words on why it matters now and the one takeaway, link with descriptive text ("Read the 7-step checklist").

## 5. Week-long repurposing plan
A simple table for the week after publishing: day, platform, which cut or angle (launch post, a stat post, the carousel, the thread, a question post, a behind-the-scenes post, a newsletter mention). Spread the angles; do not post the same hook twice.

## 6. Check every cut
- Hook works with nothing else visible? Native length and tone, different from the other cuts?
- Every claim in the source? Links tagged, no invented handles?
- Accessibility: alt text for any suggested image, camel-case multiword hashtags (#ContentStrategy), no meaning carried by emoji alone.
- Legal care: no guarantees, no implied endorsement, disclose sponsorship or affiliate links, images only if licensed or owned.

## Output template
```
# Social cuts: <article title>
Source: <path or URL>

## LinkedIn post   (hooks: 1 / 2 / 3, used: n)
## LinkedIn carousel
## X single
## X thread
## Threads
## Newsletter      (subject, preview, blurb)
## Week plan       (table)
## Image ideas     (what it shows | alt | license)
```

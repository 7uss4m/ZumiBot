---
name: video-maker-script
description: Part of the Video Maker pack. Method for writing the script of a short video (promo, product demo, explainer, social clip) - the hook in the first seconds, one idea per beat, voiceover written for the ear at about 150 words a minute and how to source it, short on-screen text with reading-time math, and a call to action fitted to the platform. Load only when the Video Maker agent or the user asks for it by name.
---

# Scripting a video

A video script is a timing document. Every line has a duration, and the total must fit the length. Write it before any visual work: motion cannot save a weak script.

## 1. Pin down the brief in four lines
At the top of the script. An unknown becomes a reasonable default marked "(assumed)".
- **Viewer:** who watches, and what they already know.
- **One message:** the single sentence the viewer should remember. If it needs "and", it is two videos.
- **Action:** what the viewer does next (visit, sign up, try, share, nothing).
- **Context:** platform, sound on or off, length, format.

Facts come only from the brief, the user's files or their site. Never invent numbers, customer names, ratings, quotes or features. A missing fact is `[NEEDED: ...]`, which the user must replace before approval.

## 2. Choose a structure
Pick one and name it:

| Structure | Use for | Beats |
|---|---|---|
| Problem → solution → proof → CTA | Promos, launches | Pain, product as the answer, one proof point, action |
| Hook → 3 steps → result → CTA | Demos, how-tos | The outcome first, three steps, the payoff |
| Question → answer → why it matters | Explainers | A question the viewer has, a plain answer, the consequence |
| Before → after | Feature clips | The old way, the switch, the new way |
| Number → meaning | Data animations | The figure, what it compares to, what to do about it |

## 3. The hook (first 2–3 seconds)
The first frame is already interesting. No logo intro, no "Hi, welcome", no fade from black.
Strong hooks: a bold claim the video proves, a surprising real number, the result before the how, the question the viewer is already asking, motion that starts mid-action.
Platforms: TikTok, Reels and Shorts decide in about 1 second, so the hook is visual and textual at once. YouTube gives about 5 seconds: state the payoff. LinkedIn and X autoplay muted: the hook must work as text alone.

## 4. Beats: one idea each
- One idea per beat (usually one scene). Cut any beat the message survives without.
- Each beat earns the next: end on a small open question or a turn.
- Vary beat length; a short beat after long ones lands as emphasis.
- Something visibly changes every 2–4 s on short-form.

## 5. Voiceover: write for the ear
- About 150 spoken words a minute (2.5 words a second). A 30 s video holds about 70 words, less with pauses. Count them.
- Short sentences, one clause each, active verbs, words people say aloud ("you", contractions).
- Numbers as spoken ("about two thirds", not "66.7%").
- Read every line aloud; if you trip, rewrite.
- 0.3–0.5 s of silence between beats; let the last line breathe before the CTA.
- VO and on-screen text are related, not identical: text is the headline, VO the explanation.

### Sourcing the voice
In this order, and say which:
1. A recording the user provides.
2. A local text-to-speech tool the user already has.
3. A hosted text-to-speech service, only with the user's OK; the API key stays in an env var and is never printed.
An AI-generated voice is disclosed to the user, and they decide whether to label it in the video (some platforms require it). Never clone a real person's voice without their consent.
Export one file per line (`vo/line-03.mp3`), measure each (`ffprobe -v error -show_entries format=duration -of csv=p=0 vo/line-03.mp3`), and set scene durations from the measurements.

## 6. On-screen text
- At most about 7 words per beat; prefer 3–5.
- One line per idea; the key word gets weight or color, not the whole line.
- Minimum time on screen: words × 0.3 s + 1 s (5 words → 2.5 s).
- If the video must work muted, the text alone carries the message.
- Sentence case, no full stops on headlines, brand terms spelled as the brand does.

## 7. Call to action
- One action, imperative, with the destination (`Try it free at example.com`).
- TikTok and Reels: 1.5–2 s, and the last frame flows back into the first so the loop replays cleanly.
- YouTube, LinkedIn, web: 3 s or more, with nothing else competing.

## 8. Length check
Add up the beats. Compare against VO words ÷ 2.5 and on-screen reading time. If it does not fit, cut a beat; never speed up the voice or shorten reading time.

## Output
In `storyboard.md` (or `script.md` when only a script is asked for):

```
Viewer: ... | Message: ... | Action: ... | Context: ...
Structure: <name>
Total: <N> s, <W> VO words (fits: yes/no)

| Beat | Time | VO | On-screen text | Words | Min read time |
```

## Done when
- The hook works in the first 2–3 s with sound off.
- One message, one action, no invented facts; every gap is `[NEEDED: ...]`.
- Every on-screen line passes the reading-time rule; the VO fits at about 150 wpm.

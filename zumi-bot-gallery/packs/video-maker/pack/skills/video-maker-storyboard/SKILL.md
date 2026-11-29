---
name: video-maker-storyboard
description: Part of the Video Maker pack. Turns an approved video script into storyboard.md - a frame-accurate shot list (duration, on-screen text, visual, motion, voiceover, audio cue, transition), the focal point of each scene, the visual system, a sound plan with licensed sources and what the build will install. Load only when the Video Maker agent or the user asks for it by name.
---

# Storyboarding a video

The storyboard is the contract between the plan and the build. Anyone should be able to build the video from it, and the user should be able to approve it without seeing a frame. Safe areas, type sizes, accessibility and licence rules are in the spec in `video-maker-render` (section 1): use them, do not restate other numbers.

## 1. Header
The first line of `storyboard.md` is `Project folder: <slug>` (lowercase-hyphen, for example `spring-launch-promo`). Then:
- Format(s): resolution, aspect, fps (default 30), total length in seconds and frames.
- Platform, and whether it must work muted.
- Defaults chosen, each marked "(assumed)".
- **What the build will install:** a new Remotion project (`npx create-video@latest --yes --blank <slug>` plus `npm install`), each `@remotion/*` package by name, and Chrome Headless Shell (downloaded on the first render). Or "nothing new" for an existing project.

## 2. Visual system (once)
- **Palette:** base, text, secondary, accent, roughly 60-30-10. Text on base 4.5:1 or more. Avoid large pure saturated red.
- **Type:** one family (two at most), sizes per the spec.
- **Grid:** margins from the spec, one alignment edge per scene.
- **Motion language:** the easing tokens from `video-maker-animate`, one stagger (3–6 frames), one transition style and its length in frames, masked line reveals for headlines unless the brand says otherwise.
- **Brand source:** `brand.json` (colors, fonts, logo paths, tone), filled from the user's files or site; unknowns are `[NEEDED: ...]`.

## 3. Sound plan
- Music mood and tempo (BPM if known), where it starts, peaks and ends.
- Sources, in order: the user's own files; CC0 or royalty-free libraries whose licence allows this use (flag any licence limited to one platform); nothing else. Each track and effect goes into `CREDITS.md` with title, author, licence and URL.
- Voice source (see `video-maker-script`) and whether the video works muted.

## 4. The shot list
One row per scene. Durations in seconds and frames; they add up to the total minus transition overlaps.

| # | Duration | On-screen text | Visual | Motion | VO | Audio cue | Transition out |
|---|---|---|---|---|---|---|---|
| 1 | 2.5 s (75 f) | "Stop losing leads" | Dark base, headline left third | Masked line reveal, stagger 4 f | "Your leads go cold in an hour." | Music in on f0, soft whoosh | Hard cut on beat |

- **On-screen text:** exact words, at most about 7 per beat, and words × 0.3 s + 1 s on screen.
- **Visual:** what is in the frame and where. Real assets by path; missing ones `[NEEDED: asset ...]`.
- **Motion:** what moves, how far, how long, which easing token. Specific enough to code.
- **VO:** the exact line, or "none".
- **Audio cue:** music, hits, effects, ducking points. Cuts land on beats when there is music.
- **Transition out:** the one style, or a hard cut. Never two transitions back to back.

## 5. Focal point per scene
Under the table, one line per scene: **what the viewer notices first, second, third.** Order it with size, contrast, color, position and motion (the moving element wins). If two things compete for first, change one.

## 6. Rhythm check
- Read the duration column: vary it; a short scene after long ones lands as emphasis.
- The hook is 2–3 s. The CTA fits the platform (1.5–2 s and a loop on TikTok and Reels, 3 s or more elsewhere).
- No text shorter than its reading time; something changes every 2–4 s; no strobing or more than 3 flashes per second.

## 7. Data and product scenes
- Data: one number or comparison per scene, with unit and source on screen. Animate the build once, then hold.
- Product UI: crop to the part that matters, scale it up, point at it (highlight, cursor, zoom).

## 8. Deliverables list
Final file(s) per format, a cover still, a sidecar `.srt` when the platform takes one, `CREDITS.md`.

## Done when
- Durations add up, in frames.
- Every scene has one focal point and readable text.
- Every asset exists or is `[NEEDED: ...]`; no invented facts.
- The install list is complete, so approving the storyboard can be the OK to install it.
- Short enough to read in two minutes.

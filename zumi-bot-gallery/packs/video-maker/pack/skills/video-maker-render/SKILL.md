---
name: video-maker-render
description: Part of the Video Maker pack. The pack's video spec (safe areas, type sizes, visual checklist, accessibility, audio mix, licences) plus the review-and-render procedure for a Remotion video - review stills and contact sheets, render commands and codecs, long renders, loudness, and an ffprobe check of the final file. Load only when the Video Maker agent or the user asks for it by name.
---

# Reviewing and rendering a video

Render nothing final until the stills pass. Report nothing as done until ffprobe agrees with the brief. Section 1 is the one spec every other Video Maker skill points to.

## 1. The spec

### Formats and safe areas
Sizes are for the format's own resolution; "on a 1080 short edge" means scale by `Math.min(width, height) / 1080`.

| Use | Aspect | Size | Keep key content out of | Typical length |
|---|---|---|---|---|
| YouTube, web, slides | 16:9 | 1920×1080 | 80 px left/right, 100 px top/bottom | 30–120 s |
| TikTok, Reels, Shorts | 9:16 | 1080×1920 | top ~270, bottom ~480, left ~65, right ~130 px (app UI) | 7–60 s |
| Feed (Instagram, Facebook) | 4:5 or 1:1 | 1080×1350 or 1080×1080 | 80 px left/right, 100 px top/bottom | 15–60 s |
| LinkedIn, X | 1:1 or 16:9 | 1080×1080 or 1920×1080 | 80 px left/right, 100 px top/bottom | 15–90 s |

Platform UI and limits change: verify the current platform spec when a size or length is tight.

### Type (on a 1080 short edge)
Headline 84 px or more, body 44 px or more, labels 32 px or more, captions 56–72 px (social) or 44–56 px (16:9). Bold weights, line height about 1.1 for headlines and 1.3 for body, at most two lines per block. `font-variant-numeric: tabular-nums` on any number that counts.

### Visual checklist (every still)
- [ ] Readable at phone size (imagine the frame 6 cm wide).
- [ ] Contrast 4.5:1 or more for every text element, including text over images (add a scrim).
- [ ] Nothing in the unsafe margins above; no clipped, overflowing or orphaned words.
- [ ] One focal point, matching the storyboard's "notices first".
- [ ] One alignment edge per scene; the same margins across scenes.
- [ ] Brand: exact colors, fonts, logo clear space, casing; palette roughly 60% base, 30% secondary, 10% accent.
- [ ] Matches its storyboard row word for word.
- [ ] No `[NEEDED: ...]`, placeholder text, debug overlay or broken image.
- [ ] Encodes well: no 1 px lines or tiny text, no large areas of pure saturated red, a light grain on big smooth gradients to stop banding.

### Accessibility
- At most 3 flashes per second; no full-frame saturated red flashes; no strobing transitions.
- Captions at most about 17–20 characters per second.
- A sidecar caption file includes meaningful non-speech sounds (`[door slams]`).

### Audio mix
- Voice is the loudest element. Music sits about 15–20 dB under the voice while it speaks (duck with a 6–10 frame ramp) and can rise in gaps.
- Sound effects are short and sparse (a soft whoosh on a transition, a click on a UI tap, a hit on a reveal), the same few through the video.
- With music, frames per beat = fps × 60 / BPM. Land cuts and reveals on beats.
- Integrated loudness about −14 LUFS for social and YouTube, about −16 LUFS for many web players and podcasts; true peak at or under −1 dBTP.

### Licences
- Music, footage, fonts, logos: only the user's own files, or files whose licence allows this use. Note each in `CREDITS.md` (title, author, licence, URL). Flag licences limited to one platform (for example, music cleared only inside one app).
- Remotion itself: free for individuals and companies of up to 3 people; a company of 4 or more needs a paid Company Licence (https://www.remotion.dev/docs/license).

## 2. Review stills
1. Per scene, pick the frame where its key element has fully landed (usually 60–70% into the scene, after the last stagger), computed from the scene's start frame.
2. `npx remotion still <id> out/review/scene-<N>.png --frame=<frame>` (add `--props=...` when the version needs them).
3. Also render frame 0 (is the hook already there?), the last frame (`--frame=-1`: is the CTA readable?) and one still at the midpoint of each transition (does the overlap look intentional?).
4. On 9:16, render the stills with the safe-area overlay prop on, so margins can be checked by eye.
5. Check each still against the visual checklist.
6. Fix and re-render the touched stills. At most 3 rounds: if a still still fails, stop and report "partial" with the failing stills and why.

### Contact sheet (to judge motion and rhythm)
Stills cannot show timing. Render a small draft and tile it:
```bash
npx remotion render <id> out/review/draft.mp4 --scale=0.25
ffmpeg -i out/review/draft.mp4 -vf "fps=4,tile=8x4" out/review/sheet-%02d.png
```
Each sheet shows 8 s at 4 frames a second. Look for: a visual change every 2–4 s, text that holds long enough to read, consistent stagger, and no dead stretches. For one scene, add `--frames=<start>-<end>`.

## 3. Render
Render only when the user asks, or at the end of the agreed process.

| Need | Command or flags |
|---|---|
| Standard delivery (default) | `npx remotion render <id> out/<name>.mp4 --codec=h264 --crf=18 --color-space=bt709` |
| Smaller file, modern players | `--codec=h265 --crf=23` (not every browser plays it) |
| Web with transparency | `--codec=vp9` to `.webm`, `--pixel-format=yuva420p --image-format=png` |
| Edit-ready with transparency | `--codec=prores --prores-profile=4444 --pixel-format=yuva444p10le --image-format=png` to `.mov` (ProRes takes no CRF) |
| GIF | `--codec=gif --every-nth-frame=2`, short and small |
| Draft | add `--scale=0.5` |
| A version from props | add `--props=props.json` |

Defaults worth knowing: image format JPEG (PNG only for transparency), audio bitrate 320k. The first render downloads Chrome Headless Shell (about 100 MB+); list it among the things the build installs.

Name outputs by format and version (`promo-9x16-v2.mp4`). Never overwrite a file the user has; write a new version.

Cover: also render a thumbnail still (`out/<name>-cover.png`) from the most telling frame, with the headline readable at small size.

### Long renders
Bash calls end after about 10 minutes. Estimate first (render a 2 s range and scale up) and tell the user when it is more than a minute.
- If ZumiBot's process tools (`zumibot_processes`: start, wait, logs) are available, start the render as a process and wait on it.
- Otherwise render in `--frames=<a>-<b>` chunks that each take under 10 minutes, then join them: write `file 'part1.mp4'` lines to `list.txt` and run `ffmpeg -f concat -safe 0 -i list.txt -c copy out/<name>.mp4`. Check the joins for audio clicks.

## 4. Loudness
1. Find an ffmpeg with the filter: `ffmpeg -hide_banner -filters | grep loudnorm`, else `npx remotion ffmpeg -hide_banner -filters | grep loudnorm`. If neither has it, report "loudness not measured".
2. Measure: `ffmpeg -hide_banner -i out/<name>.mp4 -af loudnorm=I=-14:TP=-1:LRA=11:print_format=summary -f null - 2>&1 | tail -15`.
3. Normalise only when outside 1 LU of the target, into a new file: `ffmpeg -i in.mp4 -c:v copy -af loudnorm=I=-14:TP=-1:LRA=11 -ar 48000 -c:a aac -b:a 320k out-norm.mp4`.

## 5. Verify the file
```bash
ffprobe -v error -show_entries format=duration,size:stream=codec_type,codec_name,width,height,r_frame_rate,pix_fmt,sample_rate,channels -of json out/<name>.mp4
```
Without a system ffprobe, `npx remotion ffprobe` works for H.264, H.265, VP8, VP9 and ProRes files.

Check and report each line:
- Duration equals frames ÷ fps within one frame.
- Width, height and `r_frame_rate` match the format and fps.
- Codec and `pix_fmt` as chosen (`h264`, `yuv420p` for broad playback).
- An audio stream exists when the video has sound, none when it should be silent.
- Size fits the platform's upload limit.
- Loudness within 1 LU of the target, or "not measured".

A mismatch: say it, fix it if you can, verify again. If you cannot, the delivery is partial.

## 6. Hand-off
Output path, duration, resolution, fps, codec, size, loudness, cover still, stills folder, `CREDITS.md`. Offer other formats as a next step, not as unasked renders.

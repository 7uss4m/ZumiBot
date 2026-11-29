# Remotion code shapes for the Video Maker pack

If the official `remotion-best-practices` or `remotion-docs` skill is installed (`npx remotion skills add`), it wins over this file for API shapes. When anything here disagrees with the installed version, the docs for that version win (https://www.remotion.dev/docs; the version is in `node_modules/remotion/package.json`).

This file keeps only the shapes the pack's rules rely on.

## Formats from one array

```tsx
// src/Root.tsx
import { Composition } from 'remotion';
import { Video } from './Video';
import { videoSchema, defaults } from './schema';
import { totalFrames } from './timing';

const FORMATS = [
  { id: 'Promo-16x9', width: 1920, height: 1080 },
  { id: 'Promo-9x16', width: 1080, height: 1920 },
  { id: 'Promo-1x1', width: 1080, height: 1080 },
];

export const RemotionRoot = () => (
  <>
    {FORMATS.map((f) => (
      <Composition key={f.id} id={f.id} component={Video} durationInFrames={totalFrames(30)}
        fps={30} width={f.width} height={f.height} schema={videoSchema} defaultProps={defaults} />
    ))}
  </>
);
```

## Theme tokens

```ts
// src/theme.ts
import { Easing } from 'remotion';
import brand from '../brand.json';

export const FPS = 30;
export const color = brand.colors;            // base, text, secondary, accent
export const ease = {
  enter: Easing.bezier(0.16, 1, 0.3, 1),
  exit: Easing.bezier(0.7, 0, 0.84, 0),
  move: Easing.bezier(0.65, 0, 0.35, 1),
};
export const dur = { enter: 15, exit: 9, stagger: 4 };   // frames
export const size = { headline: 84, body: 44, label: 32 }; // on a 1080 short edge
export const scaleOf = (w: number, h: number) => Math.min(w, h) / 1080;
```

## Timing with transitions

```tsx
// src/timing.ts
import { linearTiming } from '@remotion/transitions';
export const SCENES = [2.5, 3, 4, 3];                   // seconds, from the storyboard
export const transition = linearTiming({ durationInFrames: 12 });
export const sceneFrames = (fps: number) => SCENES.map((s) => Math.round(s * fps));
export const totalFrames = (fps: number) =>
  sceneFrames(fps).reduce((a, b) => a + b, 0) - transition.getDurationInFrames({ fps }) * (SCENES.length - 1);
```

```tsx
// src/Video.tsx
import { TransitionSeries } from '@remotion/transitions';
import { fade } from '@remotion/transitions/fade';
import { useVideoConfig } from 'remotion';

export const Video = (props: VideoProps) => {
  const { fps } = useVideoConfig();
  const frames = sceneFrames(fps);
  const scenes = [Hook, Problem, Solution, Cta];
  return (
    <TransitionSeries>
      {scenes.map((Scene, i) => (
        <React.Fragment key={i}>
          {i > 0 && <TransitionSeries.Transition presentation={fade()} timing={transition} />}
          <TransitionSeries.Sequence durationInFrames={frames[i]}><Scene {...props} /></TransitionSeries.Sequence>
        </React.Fragment>
      ))}
    </TransitionSeries>
  );
};
```

Never two `Transition`s in a row. `<TransitionSeries.Overlay>` adds an effect over a cut without shortening the total.

## Masked line reveal

```tsx
const Line = ({ text, delay }: { text: string; delay: number }) => {
  const frame = useCurrentFrame();
  const y = interpolate(frame - delay, [0, dur.enter], [100, 0], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease.enter,
  });
  return (
    <div style={{ overflow: 'hidden' }}>
      <div style={{ transform: `translateY(${y}%)` }}>{text}</div>
    </div>
  );
};
// lines.map((l, i) => <Line key={i} text={l} delay={i * dur.stagger} />)
```

## Count-up

```tsx
const v = interpolate(frame, [0, 30], [0, target], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease.enter });
<span style={{ fontVariantNumeric: 'tabular-nums' }}>{Math.round(v).toLocaleString('en-US')}</span>
```

## Media and ducking

```tsx
import { Video, Audio } from '@remotion/media';
import { staticFile, useCurrentFrame, interpolate } from 'remotion';

<Video src={staticFile('demo.mp4')} trimBefore={30} muted />

// music ducked under a VO line that plays from frame voStart to voEnd
const frame = useCurrentFrame();
const duck = interpolate(frame, [voStart - 8, voStart, voEnd, voEnd + 8], [0.6, 0.12, 0.12, 0.6],
  { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
<Audio src={staticFile('music.mp3')} volume={duck} />
```

Older projects: `<OffthreadVideo>` and `<Html5Audio>` from `remotion`; before 4.0.319 trim with `startFrom` / `endAt`.

## Fit text

```tsx
import { fitText } from '@remotion/layout-utils';
const { fontSize } = fitText({ text, withinWidth: width - 2 * margin, fontFamily, fontWeight: '700' });
```

Use the smaller of `fontSize` and the theme size, and load the font before measuring.

## Deterministic randomness

```ts
import { random } from 'remotion';
const x = random(`dot-${i}`) * width;   // same every frame and every render
```

## CLI used by the pack

```bash
npx remotion studio                          # scrub in the browser
npx remotion compositions                    # list ids
npx remotion still <id> out/s1.png --frame=45
npx remotion render <id> out/final.mp4 --codec=h264 --crf=18 --color-space=bt709
npx remotion add <package>                   # install a @remotion/* package at the matching version
```

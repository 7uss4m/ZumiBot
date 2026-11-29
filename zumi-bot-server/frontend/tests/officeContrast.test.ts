import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { contrast, hexToRgb, mixSrgb, type Rgb } from '../src/state/colorContrast'
import { OFFICE_EYE_SHARE } from '../src/state/bot'

const read = (f: string): string => readFileSync(new URL(`../src/styles/${f}`, import.meta.url), 'utf8')
const tokens = read('tokens.css')
const mission = read('mission.css')

type Pair = { light: Rgb; dark: Rgb }
const pair = (a: string, b: string): Pair => ({ light: hexToRgb(a), dark: hexToRgb(b) })
const LD = String.raw`light-dark\(\s*(#[0-9a-fA-F]{6})\s*,\s*(#[0-9a-fA-F]{6})\s*\)`
const one = (css: string, name: string): Pair => {
  const m = new RegExp(`${name}:\\s*${LD}`).exec(css)
  if (!m) throw new Error(`${name} not found`)
  return pair(m[1]!, m[2]!)
}

// Every agent colour, from the tokens themselves.
const agentColors = [...tokens.matchAll(new RegExp(String.raw`--agent-([a-z]+):\s*${LD}`, 'g'))].map(
  (m) => [`agent-${m[1]}`, pair(m[2]!, m[3]!)] as const
)
// Zumi Bot under every color theme: the default one, then each data-accent block's own --bot-zumi, then the floor's override.
const zumi: [string, Pair][] = [['zumi-blue', one(tokens, '--bot-zumi')]]
for (const m of tokens.matchAll(new RegExp(String.raw`\[data-accent='(\w+)'\]\s*\{[^}]*?--bot-zumi:\s*${LD}`, 'g'))) {
  zumi.push([`zumi-${m[1]}`, pair(m[2]!, m[3]!)])
}
const floorZumi = new Map(
  [...mission.matchAll(new RegExp(String.raw`\[data-accent='(\w+)'\] \.office-floor \{\s*--office-zumi:\s*${LD}`, 'g'))].map(
    (m) => [`zumi-${m[1]}`, pair(m[2]!, m[3]!)] as const
  )
)
const zumiUsed = zumi.map(([n, p]) => [n, floorZumi.get(n) ?? p] as const)

const colors = [...agentColors, ['neutral', one(mission, '--office-neutral')] as const, ...zumiUsed]
const floor = one(mission, '--office-floor')
const meet = one(mission, '--office-meet')
const eyeLight = one(mission, '--office-eye-light')

describe('office icon contrast', () => {
  it('reads every colour, the neutral and Zumi Bot under every accent', () => {
    // Guards against the regexes finding nothing: 8 agent colours, neutral, Zumi Bot in 4 color themes.
    expect(agentColors).toHaveLength(8)
    expect(zumiUsed.map(([n]) => n)).toEqual(['zumi-blue', 'zumi-teal', 'zumi-coral', 'zumi-graphite'])
  })

  for (const theme of ['light', 'dark'] as const) {
    describe(theme, () => {
      for (const [name, c] of colors) {
        // Solid bodies in the agent's colour, eyes a light tint of it: the eyes must show on the body and the body on the
        // office and meeting-room floors (yellow on the cream floor is the weakest).
        it(`${name}: the eyes show on the solid body, the body stands out on the floors`, () => {
          const eyes = mixSrgb(c[theme], OFFICE_EYE_SHARE, eyeLight[theme])
          expect(contrast(eyes, c[theme])).toBeGreaterThanOrEqual(1.3)
          expect(contrast(c[theme], floor[theme])).toBeGreaterThanOrEqual(1.3)
          expect(contrast(c[theme], meet[theme])).toBeGreaterThanOrEqual(1.3)
        })
      }
    })
  }
})

describe('colorContrast', () => {
  it('mixes like color-mix in srgb and gives WCAG ratios', () => {
    expect(mixSrgb([255, 0, 0], 50, [0, 0, 255])).toEqual([127.5, 0, 127.5])
    expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5)
    expect(contrast([255, 255, 255], [255, 255, 255])).toBe(1)
    expect(() => hexToRgb('red')).toThrow()
  })
})

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  AGENT_COLOR_HEX,
  DEFAULT_ACCENT,
  contrastText,
  contrastRatio,
  defaultGreeting,
  embedTones,
  resolveAccent,
  tonesFrom
} from '../src/embedLook'
import { COLOR_OPTIONS } from '../src/frontmatter'

const lum = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const f = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}
const ratio = (a: string, b: string): number => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('contrastText', () => {
  it('is white on dark colors and near-black on light ones', () => {
    expect(contrastText('#1d4ed8')).toBe('#ffffff')
    expect(contrastText('#000000')).toBe('#ffffff')
    expect(contrastText('#ffd400')).toBe('#111111')
    expect(contrastText('#ffffff')).toBe('#111111')
  })

  it('stays readable (at least 4.3:1) across the whole color cube', () => {
    for (let r = 0; r <= 255; r += 51)
      for (let g = 0; g <= 255; g += 51)
        for (let b = 0; b <= 255; b += 51) {
          const hex = '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')
          expect(ratio(hex, contrastText(hex)), hex).toBeGreaterThanOrEqual(4.3)
        }
  })

  it('takes upper case and falls back to white on anything that is not #rrggbb', () => {
    expect(contrastText('#FFD400')).toBe('#111111')
    expect(contrastText('red')).toBe('#ffffff')
    expect(contrastText('')).toBe('#ffffff')
  })
})

describe('resolveAccent', () => {
  it("uses the embed's own color first, lower-cased", () => {
    expect(resolveAccent('#AABBCC', 'red')).toBe('#aabbcc')
  })

  it("uses the agent's palette color when the embed has none", () => {
    expect(resolveAccent(undefined, 'blue')).toBe(AGENT_COLOR_HEX.blue)
    expect(resolveAccent('', 'cyan')).toBe(AGENT_COLOR_HEX.cyan)
  })

  it('keeps the default when both are blank or not usable', () => {
    expect(resolveAccent(undefined, null)).toBe(DEFAULT_ACCENT)
    expect(resolveAccent(undefined, 'chartreuse')).toBe(DEFAULT_ACCENT)
    expect(resolveAccent(undefined, 'constructor')).toBe(DEFAULT_ACCENT)
  })

  it("ignores an embed color that is not #rrggbb and goes on to the agent's", () => {
    expect(resolveAccent('url(x)', 'green')).toBe(AGENT_COLOR_HEX.green)
    expect(resolveAccent('#12345', null)).toBe(DEFAULT_ACCENT)
  })

  it('always returns a #rrggbb', () => {
    for (const c of [...COLOR_OPTIONS, null, 'x']) expect(resolveAccent(undefined, c)).toMatch(/^#[0-9a-f]{6}$/)
  })
})

describe('AGENT_COLOR_HEX', () => {
  it('has every palette color, and matches the light value of the app tokens', () => {
    const css = readFileSync(new URL('../../frontend/src/styles/tokens.css', import.meta.url), 'utf8')
    for (const name of COLOR_OPTIONS) {
      const m = css.match(new RegExp(`--agent-${name}: light-dark\\((#[0-9a-f]{6}),`))
      expect(AGENT_COLOR_HEX[name], name).toBe(m?.[1])
    }
  })
})

describe('defaultGreeting', () => {
  it('names the chat title', () => {
    expect(defaultGreeting('Docs Helper')).toBe('Hi! Ask me anything about Docs Helper.')
  })
})

describe('embedTones', () => {
  const check = (hex: string): void => {
    const { light, dark } = embedTones(hex)
    for (const [mode, t] of [
      ['light', light],
      ['dark', dark]
    ] as const) {
      for (const c of [t.tint, t.ink, t.glyph]) expect(c, `${hex} ${mode}`).toMatch(/^#[0-9a-f]{6}$/)
      expect(contrastRatio(t.ink, t.tint), `${hex} ${mode} ink`).toBeGreaterThanOrEqual(7)
      expect(contrastRatio(t.glyph, t.tint), `${hex} ${mode} glyph`).toBeGreaterThanOrEqual(3)
    }
  }

  it('gives readable ink (7:1) and a visible icon (3:1) on every palette color, in light and dark', () => {
    for (const hex of [...Object.values(AGENT_COLOR_HEX), DEFAULT_ACCENT]) check(hex)
  })

  it('does the same for any #rrggbb the owner may type', () => {
    for (let r = 0; r <= 255; r += 51)
      for (let g = 0; g <= 255; g += 51)
        for (let b = 0; b <= 255; b += 51) check('#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join(''))
  })

  it('draws a light wash on a light page and a deep one on a dark page, both leaning to the accent', () => {
    const { light, dark } = embedTones('#54ab38')
    expect(contrastRatio(light.tint, '#ffffff')).toBeLessThan(1.5)
    expect(contrastRatio(dark.tint, '#1c1c1f')).toBeLessThan(2.5)
    expect(light.tint).not.toBe('#ffffff')
    expect(dark.tint).not.toBe('#1c1c1f')
  })

  it('keeps the accent as the icon when it already holds 3:1, and is case-blind; a bad value uses the default', () => {
    expect(embedTones('#1D4ED8').light.glyph).toBe('#1d4ed8')
    expect(embedTones('#1D4ED8')).toEqual(embedTones('#1d4ed8'))
    expect(embedTones('red')).toEqual(embedTones(DEFAULT_ACCENT))
  })
})

describe('tonesFrom', () => {
  it('takes what the server sent, lower-cased', () => {
    const sent = {
      accent: '#112233',
      tint: '#AABBCC',
      ink: '#000000',
      glyph: '#111111',
      tintDark: '#222222',
      inkDark: '#ffffff',
      glyphDark: '#eeeeee'
    }
    expect(tonesFrom(sent)).toEqual({
      tint: '#aabbcc',
      ink: '#000000',
      glyph: '#111111',
      tintDark: '#222222',
      inkDark: '#ffffff',
      glyphDark: '#eeeeee'
    })
  })

  it('works a missing or bad one out from the accent, so an older server still gets a readable widget', () => {
    const { light, dark } = embedTones('#112233')
    expect(tonesFrom({ accent: '#112233', tint: 'url(x)', ink: 5 })).toEqual({
      tint: light.tint,
      ink: light.ink,
      glyph: light.glyph,
      tintDark: dark.tint,
      inkDark: dark.ink,
      glyphDark: dark.glyph
    })
    expect(tonesFrom({}).tint).toBe(embedTones(DEFAULT_ACCENT).light.tint)
  })
})

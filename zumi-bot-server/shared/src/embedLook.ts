// How a website embed looks (see the website embed design spec): pure rules the server and the widget share.
// Type only: the widget bundles this file, and frontmatter pulls in a YAML parser.
import type { COLOR_OPTIONS } from './frontmatter'

/** The accent of an embed whose owner and agent both set no color. */
export const DEFAULT_ACCENT = '#4f46e5'

/**
 * The palette color names an agent file may use, as the #rrggbb the app draws them with in light mode (`--agent-*` in
 * styles/tokens.css, which a test holds this table to). A page of someone else's site gets a hex, never a CSS variable.
 */
export const AGENT_COLOR_HEX: Readonly<Record<(typeof COLOR_OPTIONS)[number], string>> = {
  red: '#c4504f',
  blue: '#3f96f2',
  green: '#54ab38',
  yellow: '#f2bb3a',
  purple: '#8d5ade',
  orange: '#de8440',
  pink: '#dd5299',
  cyan: '#2ca5b0'
}

const HEX = /^#[0-9a-fA-F]{6}$/
export const isHex = (s: unknown): s is string => typeof s === 'string' && HEX.test(s)

/** The embed's own color, else its agent's palette color, else the default: always a lower-case #rrggbb. */
export function resolveAccent(embedColor: string | undefined, agentColor: string | null): string {
  if (isHex(embedColor)) return embedColor.toLowerCase()
  // Own keys only: an agent file's `color: constructor` must not read through to Object.prototype.
  if (agentColor !== null && Object.hasOwn(AGENT_COLOR_HEX, agentColor)) return AGENT_COLOR_HEX[agentColor as keyof typeof AGENT_COLOR_HEX]
  return DEFAULT_ACCENT
}

const channel = (c: number): number => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)

const WHITE = '#ffffff'
const DARK = '#111111'
const DARK_LUMINANCE = 0.0056 // of #111111

/** White or near-black, whichever reads better on `accent` (at least about 4.4:1 on any color). White for anything not #rrggbb. */
export function contrastText(accent: string): typeof WHITE | typeof DARK {
  if (!isHex(accent)) return WHITE
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(accent.slice(i, i + 2), 16) / 255)
  const l = 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
  // Contrast with white is 1.05 / (l + .05); with the dark text it is (l + .05) / (DARK + .05).
  return 1.05 / (l + 0.05) >= (l + 0.05) / (DARK_LUMINANCE + 0.05) ? WHITE : DARK
}

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]
const toHex = (c: readonly number[]): string => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')
const luminance = (hex: string): number => {
  const [r, g, b] = rgb(hex).map((v) => channel(v / 255)) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
/** WCAG contrast ratio of two #rrggbb colors. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}
/** `a` with `weight` (0..1) of `b` mixed in. */
const mix = (a: string, b: string, weight: number): string => {
  const [x, y] = [rgb(a), rgb(b)]
  return toHex(x.map((v, i) => v + (y[i]! - v) * weight))
}
/** `color` moved toward `target` in 5% steps until it holds `min`:1 on `bg` (the target itself, black or white, always does). */
function shadeUntil(color: string, target: string, bg: string, min: number): string {
  for (let w = 0; w <= 1; w += 0.05) {
    const c = mix(color, target, w)
    if (contrastRatio(c, bg) >= min) return c
  }
  return target
}

/** One theme's colors for the widget's surfaces. */
export interface EmbedTones {
  /** The soft wash the header, the bubble button and the visitor's bubbles are drawn on, as the app draws an agent's avatar tile. */
  tint: string
  /** Text on the tint: at least 7:1. */
  ink: string
  /** The icon on the tint: the accent itself, moved only as far as it takes to hold 3:1. */
  glyph: string
}

const PAGE_LIGHT = '#ffffff'
const PAGE_DARK = '#1c1c1f' // the widget's own dark panel (frontend/src/embed/main.ts)

/**
 * The tint, ink and icon colors of an accent, for a light and a dark page. A solid accent under dark text reads badly
 * (and white text on a light accent worse), so the surfaces take a wash of it with ink derived from it; the solid accent
 * stays for the send button and the focus ring. Defined for any #rrggbb.
 */
export function embedTones(accent: string): { light: EmbedTones; dark: EmbedTones } {
  const a = isHex(accent) ? accent.toLowerCase() : DEFAULT_ACCENT
  const lightTint = mix(PAGE_LIGHT, a, 0.22)
  // A light accent (white, yellow) washes the dark page too bright for any ink to hold 7:1 on it, so its wash is thinned until one can.
  let darkTint = mix(PAGE_DARK, a, 0.3)
  let darkInk = shadeUntil(a, '#ffffff', darkTint, 7)
  for (let w = 0.28; w >= 0 && contrastRatio(darkInk, darkTint) < 7; w -= 0.02) {
    darkTint = mix(PAGE_DARK, a, Math.max(w, 0))
    darkInk = shadeUntil(a, '#ffffff', darkTint, 7)
  }
  return {
    light: { tint: lightTint, ink: shadeUntil(a, '#000000', lightTint, 7), glyph: shadeUntil(a, '#000000', lightTint, 3) },
    dark: { tint: darkTint, ink: darkInk, glyph: shadeUntil(a, '#ffffff', darkTint, 3) }
  }
}

/**
 * The six tone colors of a config answer, each as sent when it is a #rrggbb, else worked out from the accent: an older server,
 * or a damaged answer, still gets a readable widget.
 */
export function tonesFrom(body: {
  accent?: unknown
  tint?: unknown
  ink?: unknown
  glyph?: unknown
  tintDark?: unknown
  inkDark?: unknown
  glyphDark?: unknown
}): {
  tint: string
  ink: string
  glyph: string
  tintDark: string
  inkDark: string
  glyphDark: string
} {
  const { light, dark } = embedTones(isHex(body.accent) ? body.accent : DEFAULT_ACCENT)
  const pick = (v: unknown, fallback: string): string => (isHex(v) ? v.toLowerCase() : fallback)
  return {
    tint: pick(body.tint, light.tint),
    ink: pick(body.ink, light.ink),
    glyph: pick(body.glyph, light.glyph),
    tintDark: pick(body.tintDark, dark.tint),
    inkDark: pick(body.inkDark, dark.ink),
    glyphDark: pick(body.glyphDark, dark.glyph)
  }
}

/** The first bubble when the owner wrote no greeting. Client-side only, like a written one: the agent never sees it. */
export const defaultGreeting = (title: string): string => `Hi! Ask me anything about ${title}.`

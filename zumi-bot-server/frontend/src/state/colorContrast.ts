// sRGB mixing and WCAG contrast on hex colors: what `color-mix(in srgb, …)` gives and how legible it is.
export type Rgb = [number, number, number]

export function hexToRgb(hex: string): Rgb {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) throw new Error(`not a #rrggbb color: ${hex}`)
  const n = parseInt(m[1]!, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/** `color-mix(in srgb, a share%, b)`: a straight blend of the gamma-encoded channels. */
export const mixSrgb = (a: Rgb, share: number, b: Rgb): Rgb =>
  [0, 1, 2].map((i) => (a[i]! * share) / 100 + (b[i]! * (100 - share)) / 100) as Rgb

function luminance([r, g, b]: Rgb): number {
  const lin = (c: number): number => {
    const v = c / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

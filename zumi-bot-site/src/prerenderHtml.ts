// Pure parts of the prerender step (scripts/prerender.mjs) and of mount.ts, kept apart so tests can check them.
const EMPTY_ROOT = '<div id="root"></div>'

/**
 * Where a prerendered element keeps its React `style` prop. The CSP (style-src 'self') blocks style attributes in the
 * served HTML, so the prerender moves each one here and mount.ts sets it through the CSSOM, which the CSP allows,
 * just before hydration; the DOM then holds the styles React expects.
 */
export const STYLE_ATTR = 'data-style'

/**
 * A built page with its rendered body put into the empty root, so crawlers that run no script read the page text.
 * Throws, failing the build, when the root is missing or not empty, the render is empty, or it holds a script (the CSP
 * allows only the bundle's own files).
 */
export function fillRoot(file: string, html: string, body: string): string {
  const at = html.indexOf(EMPTY_ROOT)
  if (at < 0 || html.includes(EMPTY_ROOT, at + 1)) throw new Error(`${file}: needs exactly one empty ${EMPTY_ROOT}`)
  if (body.trim() === '') throw new Error(`${file}: the page rendered nothing`)
  if (/<script\b/i.test(body)) throw new Error(`${file}: the rendered page holds a <script>, which the CSP blocks`)
  // Text escapes `"`, so ` style="` can only be an attribute.
  const styled = body.replaceAll(' style="', ` ${STYLE_ATTR}="`)
  // Sliced, not String.replace, so a `$` in the page text is never read as a replacement pattern.
  return `${html.slice(0, at)}<div id="root">${styled}</div>${html.slice(at + EMPTY_ROOT.length)}`
}

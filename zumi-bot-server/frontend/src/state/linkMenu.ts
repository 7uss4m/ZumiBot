/** The absolute http(s) address a chat link points at, or null for anything else (mailto:, javascript:, no href): only these get the link menu. */
export function linkMenuUrl(href: string | undefined, base: string): string | null {
  if (!href) return null
  try {
    const url = new URL(href, base)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

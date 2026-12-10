export interface Part {
  kind: 'text' | 'link' | 'code' | 'block'
  value: string
}

// A bare URL; trailing punctuation is trimmed after, so "(see https://x.y/z)." links only the address.
const URL_RE = /https?:\/\/[^\s<>"'`]+/g
const FENCE = /```[^\n`]*\n([\s\S]*?)\n?```/g
const INLINE = /`([^`\n]+)`/g

/** Only http(s): the one scheme a link in a visitor's page may have. */
export function isHttpUrl(s: string): boolean {
  try {
    const p = new URL(s).protocol
    return p === 'http:' || p === 'https:'
  } catch {
    return false
  }
}

const TRAIL_PUNCT = '.,;:!?]}'

/**
 * Drops sentence punctuation from the end of a matched URL, keeping a `)` that closes a `(` inside it (Wikipedia-style
 * addresses). A backwards loop with the counts taken once: agent text has no size limit, a regex on a long run is quadratic.
 */
function trimUrl(url: string): string {
  let open = 0
  let close = 0
  for (let i = 0; i < url.length; i++) {
    if (url[i] === '(') open++
    else if (url[i] === ')') close++
  }
  let end = url.length
  while (end > 0) {
    const c = url[end - 1]
    if (c === ')') {
      if (close <= open) break
      close--
    } else if (!TRAIL_PUNCT.includes(c)) break
    end--
  }
  return url.slice(0, end)
}

function linkify(text: string, out: Part[]): void {
  let last = 0
  for (const m of text.matchAll(URL_RE)) {
    const url = trimUrl(m[0])
    if (!isHttpUrl(url)) continue
    const at = m.index ?? 0
    if (at > last) out.push({ kind: 'text', value: text.slice(last, at) })
    out.push({ kind: 'link', value: url })
    last = at + url.length
  }
  if (last < text.length) out.push({ kind: 'text', value: text.slice(last) })
}

function inline(text: string, out: Part[]): void {
  let last = 0
  for (const m of text.matchAll(INLINE)) {
    const at = m.index ?? 0
    if (at > last) linkify(text.slice(last, at), out)
    out.push({ kind: 'code', value: m[1] })
    last = at + m[0].length
  }
  if (last < text.length) linkify(text.slice(last), out)
}

/**
 * Splits agent text into what the widget draws: plain text, http(s) links, inline code and fenced blocks. Pure data, never HTML:
 * the widget sets every value with `textContent`, so nothing the agent writes can become markup.
 */
export function toParts(text: string): Part[] {
  const raw: Part[] = []
  let last = 0
  for (const m of text.matchAll(FENCE)) {
    const at = m.index ?? 0
    if (at > last) inline(text.slice(last, at), raw)
    raw.push({ kind: 'block', value: m[1] })
    last = at + m[0].length
  }
  if (last < text.length) inline(text.slice(last), raw)
  // Neighbouring text pieces (a skipped link, an unmatched backtick) are one run.
  const out: Part[] = []
  for (const p of raw) {
    const prev = out[out.length - 1]
    if (p.kind === 'text' && prev?.kind === 'text') prev.value += p.value
    else out.push({ ...p })
  }
  return out
}

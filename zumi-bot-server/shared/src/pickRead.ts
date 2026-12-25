// Page-side readers of a picked element, run by the agent's browser (serialized into the page) and by the Chrome extension.
// No imports, and each reader stays self-contained: a serialized function takes nothing of this file with it.

/** The values the page-side readers get; the snippet and selector bounds of Task 1, with the margin the scrub needs. */
export interface PickReadLimits {
  htmlMax: number
  depth: number
  attrMax: number
  selectorMax: number
  classMax: number
  /**
   * An element of the user's own browser, where they may be signed in: attributes that carry state or tokens are left out and
   * addresses lose their query. `text: false` also leaves out every word. Absent: the agent's own browser, read as it is.
   */
  own?: { text: boolean }
}

/** Page-side, in the element's own frame: its tag and first class, for the hover label. Self-contained, since it is serialized. */
export function readTag(start: Element, a: PickReadLimits): { tag: string; className: string } {
  const el = start.nodeType === 1 ? start : start.parentElement!
  const first = (el.getAttribute('class') ?? '').trim().split(/\s+/)[0] ?? ''
  return { tag: el.localName, className: first.slice(0, a.classMax) }
}

/**
 * Page-side, in the element's own frame, serialized, so self-contained: selectors (id, data-*, attribute, class, path, each
 * matching this element alone, none longer than the limit: one too long is skipped, never cut, so a secret in it stays whole for
 * the scrub) and the HTML snippet. The snippet never holds a typed value: input, textarea and select values, the text of a
 * textarea, of an editable area and of anything masked (the vault masks every field it fills with -webkit-text-security).
 */
export function readPick(start: Element, a: PickReadLimits): { tag: string; className: string; selectors: string[]; html: string } {
  const el = start.nodeType === 1 ? start : start.parentElement!
  const view = el.ownerDocument.defaultView!
  const root = el.getRootNode() as Document | ShadowRoot
  const unique = (sel: string): boolean => {
    try {
      const all = root.querySelectorAll(sel)
      return all.length === 1 && all[0] === el
    } catch {
      return false
    }
  }
  const quote = (s: string) => '"' + s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\a ') + '"'
  const selectors: string[] = []
  const add = (sel: string): boolean => {
    if (sel.length > a.selectorMax || selectors.includes(sel) || !unique(sel)) return false
    selectors.push(sel)
    return true
  }
  const tag = el.localName
  if (el.id) add('#' + view.CSS.escape(el.id))
  // Test hooks only: any other data-* is app state (ids, tokens, JSON) and says nothing stable about the element.
  for (const name of ['data-testid', 'data-test', 'data-cy']) {
    const v = el.getAttribute(name)
    if (v && add('[' + name + '=' + quote(v) + ']')) break
  }
  for (const name of a.own?.text === false ? ['role'] : ['name', 'aria-label', 'role']) {
    const v = el.getAttribute(name)
    if (v && add(tag + '[' + name + '=' + quote(v) + ']')) break
  }
  const classes = Array.from(el.classList).slice(0, 4)
  if (classes.length) add(tag + classes.map((c) => '.' + view.CSS.escape(c)).join(''))
  // From the element upward until the path alone matches it.
  const parts: string[] = []
  for (let node: Element | null = el; node; node = node.parentElement) {
    const same = node.parentElement ? Array.from(node.parentElement.children).filter((c) => c.localName === node!.localName) : []
    parts.unshift(node.localName + (same.length > 1 ? ':nth-of-type(' + (same.indexOf(node) + 1) + ')' : ''))
    const path = parts.join(' > ')
    if (unique(path)) {
      add(path)
      break
    }
  }

  const VOID = ['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']
  const hidesText = (e: Element) => {
    const masked = view.getComputedStyle(e).getPropertyValue('-webkit-text-security')
    return (
      ['textarea', 'script', 'style', 'noscript'].includes(e.localName) ||
      (masked !== '' && masked !== 'none') ||
      (e as HTMLElement).isContentEditable === true
    )
  }
  const TESTS = ['data-testid', 'data-test', 'data-cy']
  const URLS = ['href', 'xlink:href', 'src', 'action', 'formaction', 'poster', 'data', 'cite', 'background']
  // What an attribute may say of the user's own page: null leaves it out.
  const ownValue = (name: string, value: string, text: boolean): string | null => {
    if (['class', 'type', 'role'].includes(name) || TESTS.includes(name)) return value
    if (!text || name === 'value' || name === 'nonce' || name === 'srcdoc' || name === 'srcset' || name === 'ping') return null
    if (name.startsWith('on') || name.startsWith('data-')) return null
    if (URLS.includes(name)) return /^\s*(data|blob|javascript):/i.test(value) ? '…' : value.split(/[?#]/)[0]!
    if (name === 'style') return value.replace(/url\([^)]*\)?/gi, 'url(…)')
    return value
  }
  const write = (e: Element, depth: number): string => {
    const name = e.localName
    const field = ['input', 'textarea', 'select'].includes(name) || hidesText(e)
    let out = '<' + name
    for (const at of Array.from(e.attributes)) {
      if (at.name === 'value' && field) continue
      const value = a.own ? ownValue(at.name.toLowerCase(), at.value, a.own.text) : at.value
      if (value === null) continue
      out += ' ' + at.name.slice(0, a.attrMax) + '="' + value.slice(0, a.attrMax).replace(/"/g, '&quot;') + '"'
    }
    out += '>'
    if (VOID.includes(name)) return out
    if (depth >= a.depth || hidesText(e)) return out + (e.childNodes.length ? '…' : '') + '</' + name + '>'
    for (const child of Array.from(e.childNodes)) {
      if (out.length > a.htmlMax) break
      if (child.nodeType === 1) out += write(child as Element, depth + 1)
      else if (child.nodeType === 3) {
        const words = (child.nodeValue ?? '').replace(/\s+/g, ' ').trim()
        out += words && a.own?.text === false ? '…' : words
      }
    }
    return out + '</' + name + '>'
  }
  const first = (el.getAttribute('class') ?? '').trim().split(/\s+/)[0] ?? ''
  return { tag, className: first.slice(0, a.classMax), selectors, html: write(el, 0).slice(0, a.htmlMax) }
}

/**
 * What `browser_computed_style` reads: a fixed list, so an agent can't ask for every property of a page (or a custom one a
 * page stuffs with text). Kept apart from chromiumAdapter.ts so the server can use it without reaching Playwright.
 */
export const COMPUTED_STYLE_PROPS: readonly string[] = Object.freeze([
  'color',
  'background-color',
  'opacity',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-transform',
  'text-align',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'border-top-width',
  'border-right-width',
  'border-bottom-width',
  'border-left-width',
  'border-top-style',
  'border-right-style',
  'border-bottom-style',
  'border-left-style',
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'border-top-left-radius',
  'border-top-right-radius',
  'border-bottom-right-radius',
  'border-bottom-left-radius',
  'box-shadow',
  'gap',
  'display',
  'width',
  'height'
])
/** The most an agent gets of one value; the worker hands it over SCRUB_MARGIN longer, as page text (browserLimits.ts). */
export const STYLE_VALUE_MAX = 200

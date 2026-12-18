// The website widget (embed.js): a chat bubble any page can add with one script tag. Plain DOM in a closed shadow root, no
// dependencies. It runs inside pages we do not control, so every dynamic value goes in with textContent or a property, never
// innerHTML, and nothing here reads or sets a cookie.
import { DEFAULT_ACCENT, contrastText, defaultGreeting, isHex, tonesFrom } from '@zumibot/shared/embedLook'
import { EMBED_COPY, EMBED_DEFAULTS, isPublicKey, type EmbedPublicConfig, type VisitorItem } from '@zumibot/shared/embeds'
import { drawBlocks } from './drawMarkdown'
import { parseMarkdown } from './renderText'
import { STABLE_MS, nextDelay, shouldGiveUp, sseParser } from './stream'
import { visitorIdFrom } from './visitor'

declare global {
  interface Window {
    __zumibotEmbed?: string
  }
}

const ROLES = new Set<string>(['visitor', 'agent', 'support'])
const POWERED_BY = 'https://zumibot.run'
const POST_TRIES = 3
const ASK_FIRST = "Write your question first, then we'll let the team know."

const DAY_MS = 86_400_000

const CSS = `
:host { all: initial }
.root { --bg: #fff; --fg: #1d1d1f; --muted: #6e6e73; --line: #e3e3e8; --soft: #f3f3f6; --accent: #4f46e5; --on-accent: #fff;
  --tint: var(--tint-l); --ink: var(--ink-l); --glyph: var(--glyph-l);
  font: 14px/1.45 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: var(--fg); direction: ltr }
@media (prefers-color-scheme: dark) { .root { --bg: #1c1c1f; --fg: #f2f2f5; --muted: #a0a0aa; --line: #34343a; --soft: #2a2a2f;
  --tint: var(--tint-d); --ink: var(--ink-d); --glyph: var(--glyph-d) } }
* { box-sizing: border-box }
button { font: inherit; color: inherit; cursor: pointer }
button:focus-visible, a:focus-visible, textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }
.bubble { position: relative; width: 56px; height: 56px; border-radius: 50%; border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
  background: var(--tint); color: var(--glyph); display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 16px rgba(0,0,0,.25) }
.bubble svg { width: 26px; height: 26px; fill: currentColor }
.bubble.unread::after { content: ''; position: absolute; top: 2px; right: 2px; width: 12px; height: 12px; border-radius: 50%;
  background: #e5484d; border: 2px solid var(--bg) }
.panel { position: absolute; right: 0; bottom: 68px; width: 360px; max-width: calc(100vw - 24px); height: min(560px, calc(100vh - 110px));
  display: flex; flex-direction: column; background: var(--bg); border: 1px solid var(--line); border-radius: 14px; overflow: hidden;
  box-shadow: 0 8px 32px rgba(0,0,0,.25) }
.panel[hidden] { display: none }
.head { display: flex; align-items: center; gap: 8px; padding: 12px 14px; background: var(--tint); color: var(--ink);
  border-bottom: 1px solid color-mix(in srgb, var(--accent) 30%, var(--line)) }
.title { flex: 1; font-weight: 600; font-size: 15px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.close { display: flex; border: 0; background: transparent; color: inherit; padding: 4px; border-radius: 6px }
.close svg { width: 20px; height: 20px; fill: currentColor }
.list { flex: 1; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 8px }
.rows { display: flex; flex-direction: column; gap: 8px }
.row { display: flex; flex-direction: column; max-width: 85%; align-items: flex-start }
.row.visitor { align-self: flex-end; align-items: flex-end }
.row.agent { flex-direction: row; align-items: flex-end; gap: 6px }
.col { display: flex; flex-direction: column; align-items: inherit; min-width: 0 }
.avatar { width: 24px; height: 24px; flex: none; border-radius: 50%; background: var(--tint); display: flex; align-items: center; justify-content: center }
.avatar[hidden] { display: none }
.avatar img { width: 16px; height: 16px; display: block }
.avatar.in-head { width: 28px; height: 28px; background: transparent }
.avatar.in-head img { width: 26px; height: 26px }
.avatar.on-bubble { width: 34px; height: 34px; background: transparent }
.avatar.on-bubble img { width: 34px; height: 34px }
.who { font-size: 11px; color: var(--muted); margin: 0 4px 2px }
.msg { padding: 8px 12px; border-radius: 14px; background: var(--soft); overflow-wrap: anywhere; min-width: 0; max-width: 100% }
.msg.plain { white-space: pre-wrap }
.msg > :first-child { margin-top: 0 }
.msg > :last-child { margin-bottom: 0 }
.msg p { margin: 0 0 8px }
.msg h1, .msg h2, .msg h3, .msg h4, .msg h5, .msg h6 { margin: 10px 0 6px; font-weight: 600; line-height: 1.3; font-size: 1em }
.msg h1 { font-size: 1.2em } .msg h2 { font-size: 1.12em } .msg h3 { font-size: 1.05em }
.msg ul, .msg ol { margin: 4px 0 8px; padding-inline-start: 20px }
.msg li { margin: 2px 0 }
.msg li > p { margin: 0 }
.msg li > ul, .msg li > ol { margin: 2px 0 }
.msg blockquote { margin: 6px 0; padding: 2px 0 2px 10px; border-inline-start: 3px solid color-mix(in srgb, var(--accent) 45%, var(--line)); color: var(--muted) }
.msg hr { border: 0; border-top: 1px solid var(--line); margin: 10px 0 }
.msg .table { overflow-x: auto; margin: 6px 0 8px }
.msg table { border-collapse: collapse; font-size: 13px }
.msg th, .msg td { border: 1px solid var(--line); padding: 4px 8px; text-align: start; vertical-align: top }
.msg th { font-weight: 600; background: rgba(127,127,127,.12) }
.agent .msg, .dots { background: var(--soft); background: color-mix(in srgb, var(--accent) 14%, var(--bg)) }
.visitor .msg { background: var(--tint); color: var(--ink); border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent) }
.msg a { color: inherit; text-decoration: underline }
.msg code { font: 12.5px ui-monospace, SFMono-Regular, Menlo, monospace; background: rgba(127,127,127,.2); padding: 1px 4px; border-radius: 4px }
.msg pre { margin: 6px 0; padding: 8px; overflow-x: auto; background: rgba(127,127,127,.18); border-radius: 8px; white-space: pre }
.msg pre code { background: none; padding: 0 }
.note { align-self: center; font-size: 12px; color: var(--muted); text-align: center }
.dots { display: flex; gap: 4px; padding: 10px 12px; width: 56px; border-radius: 14px }
.dots[hidden] { display: none }
.dots i { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); animation: blink 1.2s infinite both }
.dots i:nth-child(2) { animation-delay: .2s }
.dots i:nth-child(3) { animation-delay: .4s }
@keyframes blink { 0%, 80%, 100% { opacity: .25 } 40% { opacity: 1 } }
@media (prefers-reduced-motion: reduce) { .dots i { animation: none; opacity: .6 } }
.notice { padding: 8px 14px; font-size: 12.5px; background: var(--soft); border-top: 1px solid var(--line) }
.notice[hidden] { display: none }
.form { padding: 10px 12px }
.box { display: flex; align-items: flex-end; gap: 6px; padding: 4px 4px 4px 14px; background: var(--soft); border: 1px solid var(--line);
  border-radius: 22px; transition: border-color .15s, box-shadow .15s }
.box:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent) }
textarea { flex: 1; min-width: 0; height: 34px; max-height: 120px; margin: 0; padding: 6px 0; resize: none; overflow-y: hidden;
  font: inherit; font-size: 16px; line-height: 22px; color: var(--fg); background: transparent; border: 0; outline: none; scrollbar-width: thin }
textarea::placeholder { color: var(--muted) }
textarea:focus-visible { outline: none }
textarea:disabled, .send:disabled { opacity: .5; cursor: not-allowed }
.send { width: 34px; height: 34px; flex: none; border: 0; border-radius: 50%; background: var(--accent); color: var(--on-accent);
  display: flex; align-items: center; justify-content: center; transition: filter .15s }
.send:not(:disabled):hover { filter: brightness(1.1) }
.send svg { width: 17px; height: 17px; fill: currentColor }
.foot { display: flex; justify-content: space-between; gap: 8px; padding: 0 14px 10px; font-size: 11.5px; color: var(--muted) }
.foot a, .foot button { color: inherit }
.foot button { border: 0; background: none; padding: 0; text-decoration: underline; font-size: inherit }
.foot button:disabled { opacity: .5; cursor: not-allowed; text-decoration: none }
.list { overscroll-behavior: contain }
/* A phone has no room for a floating card: the open chat takes the whole screen, and its close button replaces the bubble. */
@media (max-width: 480px) {
  .panel { position: fixed; inset: 0; width: auto; max-width: none; height: auto; border: 0; border-radius: 0; box-shadow: none;
    padding: 0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left) }
  .head { padding-top: calc(12px + env(safe-area-inset-top)) }
  .root.open .bubble { display: none }
}
`

const SVG_NS = 'http://www.w3.org/2000/svg'
function icon(path: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const p = document.createElementNS(SVG_NS, 'path')
  p.setAttribute('d', path)
  svg.append(p)
  return svg
}
const CHAT_PATH = 'M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z'
const CLOSE_PATH = 'M6.4 5l5.6 5.6L17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4z'
const SEND_PATH = 'M3 20l18-8L3 4v6l11 2-11 2z'

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/** A random url-safe id of 22 characters (128 bits): the shape the server's visitor and message ids have. */
function randomId(): string {
  const bytes = new Uint8Array(16)
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes)
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function safeStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  try {
    return window.localStorage
  } catch {
    return { getItem: () => null, setItem: () => undefined }
  }
}

function asItem(v: unknown): VisitorItem | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (typeof o.id !== 'string' || typeof o.text !== 'string' || typeof o.role !== 'string' || !ROLES.has(o.role)) return null
  return { id: o.id, role: o.role as VisitorItem['role'], text: o.text, at: typeof o.at === 'number' ? o.at : 0 }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function currentScript(): HTMLScriptElement | null {
  const cur = document.currentScript
  if (cur instanceof HTMLScriptElement && cur.dataset.embed) return cur
  return document.querySelector<HTMLScriptElement>('script[data-embed][src*="/embed.js"]')
}

async function start(script: HTMLScriptElement): Promise<void> {
  const key = script.dataset.embed ?? ''
  if (!isPublicKey(key) || !script.src) return
  // The server is wherever the script came from, never the host page.
  const base = new URL(script.src).origin
  if (window.__zumibotEmbed === key) return
  window.__zumibotEmbed = key
  const q = `k=${encodeURIComponent(key)}`
  const visitorId = visitorIdFrom(safeStorage(), randomId)

  let cfg: EmbedPublicConfig
  try {
    const res = await fetch(`${base}/api/embed/config?${q}`, { credentials: 'omit' })
    if (!res.ok) return
    const body = (await res.json()) as Partial<EmbedPublicConfig>
    if (typeof body.title !== 'string') return
    cfg = {
      title: body.title,
      open: body.open !== false,
      greeting: typeof body.greeting === 'string' && body.greeting.trim() !== '' ? body.greeting : undefined,
      accent: isHex(body.accent) ? body.accent : DEFAULT_ACCENT,
      ...tonesFrom(body)
    }
  } catch {
    return // unreachable or not allowed for this site: the page just has no widget
  }
  if (document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }))

  // ---- DOM
  const host = document.createElement('div')
  host.style.cssText = 'all:initial;position:fixed;right:20px;bottom:20px;z-index:2147483000'
  const root = host.attachShadow({ mode: 'closed' })
  try {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(CSS)
    root.adoptedStyleSheets = [sheet] // a constructed sheet is not blocked by the page's style-src
  } catch {
    root.append(el('style', undefined, CSS))
  }
  const wrap = el('div', 'root')
  wrap.style.setProperty('--accent', cfg.accent)
  wrap.style.setProperty('--on-accent', contrastText(cfg.accent))
  // The header, bubble button and visitor bubbles sit on a wash of the accent with ink derived from it, in each theme (the CSS picks).
  for (const [name, value] of [
    ['tint-l', cfg.tint],
    ['ink-l', cfg.ink],
    ['glyph-l', cfg.glyph],
    ['tint-d', cfg.tintDark],
    ['ink-d', cfg.inkDark],
    ['glyph-d', cfg.glyphDark]
  ])
    wrap.style.setProperty(`--${name}`, value)
  // The agent's icon, drawn by the server in the text color that reads on the accent. Needs `crossorigin`: the server only
  // answers a request that names the page's origin. One that cannot load (a page's img-src, a removed agent) leaves no gap.
  // `v` is the accent: the image's color follows it, and the response is cached for minutes.
  const iconUrl = `${base}/api/embed/icon?${q}&v=${cfg.accent.slice(1)}`
  const avatar = (cls: string): HTMLSpanElement => {
    const box = el('span', `avatar ${cls}`)
    const img = el('img')
    img.alt = ''
    img.setAttribute('aria-hidden', 'true')
    img.crossOrigin = 'anonymous'
    img.addEventListener('error', () => box.remove())
    img.src = iconUrl
    box.append(img)
    return box
  }

  const bubble = el('button', 'bubble')
  bubble.type = 'button'
  bubble.setAttribute('aria-label', 'Open chat')
  bubble.setAttribute('aria-expanded', 'false')
  const chatGlyph = icon(CHAT_PATH)
  bubble.append(chatGlyph)
  const bubbleIcon = avatar('on-bubble')
  bubbleIcon.hidden = true
  bubbleIcon.querySelector('img')?.addEventListener('load', () => {
    bubbleIcon.hidden = false
    chatGlyph.remove()
  })
  bubble.append(bubbleIcon)

  const panel = el('div', 'panel')
  panel.hidden = true
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', cfg.title)
  const head = el('div', 'head')
  const closeBtn = el('button', 'close')
  closeBtn.append(icon(CLOSE_PATH))
  closeBtn.type = 'button'
  closeBtn.setAttribute('aria-label', 'Close chat')
  head.append(avatar('in-head'), el('div', 'title', cfg.title), closeBtn)

  const list = el('div', 'list')
  list.setAttribute('role', 'log')
  list.setAttribute('aria-live', 'polite')
  const rows = el('div', 'rows')
  const dots = el('div', 'dots')
  dots.hidden = true
  dots.setAttribute('role', 'status')
  dots.setAttribute('aria-label', 'Typing')
  dots.append(el('i'), el('i'), el('i'))
  // Client-side only, set by the owner or the default: never stored, never sent to the agent.
  const greet = el('div', 'row agent')
  const greetMsg = el('div', 'msg', cfg.greeting ?? defaultGreeting(cfg.title))
  greetMsg.dir = 'auto'
  greet.append(avatar('in-row'), greetMsg)
  list.append(greet)
  list.append(rows, dots)

  const notice = el('div', 'notice')
  notice.hidden = true
  notice.setAttribute('role', 'status')

  const form = el('form', 'form')
  const input = el('textarea')
  input.rows = 1
  input.maxLength = EMBED_DEFAULTS.textMax
  input.placeholder = 'Type a message...'
  input.setAttribute('aria-label', 'Your message')
  input.dir = 'auto'
  const sendBtn = el('button', 'send')
  sendBtn.type = 'submit'
  sendBtn.setAttribute('aria-label', 'Send')
  sendBtn.append(icon(SEND_PATH))
  const box = el('div', 'box')
  box.append(input, sendBtn)
  form.append(box)

  const foot = el('div', 'foot')
  const humanBtn = el('button', undefined, 'Talk to a person')
  humanBtn.type = 'button'
  const powered = el('a', undefined, 'Powered by ZumiBot')
  powered.href = POWERED_BY
  powered.target = '_blank'
  powered.rel = 'noopener nofollow'
  foot.append(humanBtn, powered)

  panel.append(head, list, notice, form, foot)
  wrap.append(panel, bubble)
  root.append(wrap)
  document.body.append(host)

  // ---- State
  const seen = new Set<string>()
  let items: VisitorItem[] = []
  let started = false
  let stopped = false
  let isOpen = false
  let busy = false
  let lockTimer: ReturnType<typeof setTimeout> | undefined
  let streamCtl: AbortController | null = null
  // Connection tries that failed in a row. A revoked key answers 404 without CORS headers, so the page sees only a network error.
  let failures = 0

  const say = (text: string): void => {
    notice.textContent = text
    notice.hidden = text === ''
  }
  const syncInput = (): void => {
    const off = stopped || lockTimer !== undefined
    input.disabled = off
    sendBtn.disabled = off
    humanBtn.disabled = stopped
  }
  const toBottom = (): void => {
    list.scrollTop = list.scrollHeight
  }
  const setTyping = (on: boolean): void => {
    dots.hidden = !on
    if (on) toBottom()
  }

  function rowFor(item: VisitorItem): HTMLElement {
    const row = el('div', `row ${item.role}`)
    if (item.role === 'agent') row.append(avatar('in-row'))
    const col = el('div', 'col')
    if (item.role === 'support') col.append(el('div', 'who', 'Support team'))
    const msg = el('div', 'msg')
    msg.dir = 'auto'
    // A visitor's own words stay as typed; agent and Support-team replies are markdown.
    if (item.role === 'visitor') {
      msg.classList.add('plain')
      msg.textContent = item.text
    } else drawBlocks(msg, parseMarkdown(item.text))
    col.append(msg)
    row.append(col)
    return row
  }

  /** Adds items the chat has not shown yet (history and the stream can both bring one); returns the new ones. */
  function add(batch: VisitorItem[], where: 'end' | 'start' = 'end'): VisitorItem[] {
    const fresh = batch.filter((i) => !seen.has(i.id))
    if (fresh.length === 0) return fresh
    for (const i of fresh) seen.add(i.id)
    if (where === 'start') {
      items = [...fresh, ...items]
      rows.replaceChildren(...items.map(rowFor))
    } else {
      items = [...items, ...fresh]
      rows.append(...fresh.map(rowFor))
    }
    toBottom()
    return fresh
  }

  function note(text: string): void {
    rows.append(el('div', 'note', text))
    toBottom()
  }

  /** Over for good: a cap, a removed embed or a key that no longer works. No reconnect, no input. */
  function stop(copy: string): void {
    stopped = true
    streamCtl?.abort()
    clearTimeout(lockTimer)
    lockTimer = undefined
    setTyping(false)
    say(copy)
    syncInput()
  }

  /** The visitor cannot send until `until` (a rate or day cap): the server's words stay up until then. */
  function lock(until: number, copy: string): void {
    clearTimeout(lockTimer)
    say(copy)
    const wait = Math.min(Math.max(until - Date.now(), 1000), DAY_MS)
    lockTimer = setTimeout(() => {
      lockTimer = undefined
      if (stopped) return
      say('')
      syncInput()
    }, wait)
    syncInput()
  }

  // ---- Network
  async function call(
    method: 'GET' | 'POST',
    path: string,
    extra: string,
    body?: unknown
  ): Promise<{ status: number; json: Record<string, unknown> } | null> {
    try {
      const res = await fetch(`${base}/api/embed/${path}?${q}${extra}`, {
        method,
        credentials: 'omit',
        ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      })
      let json: Record<string, unknown> = {}
      try {
        const parsed: unknown = await res.json()
        if (parsed && typeof parsed === 'object') json = parsed as Record<string, unknown>
      } catch {
        // an answer with no JSON body: the status is all there is
      }
      return { status: res.status, json }
    } catch {
      return null
    }
  }

  async function loadHistory(initial: boolean): Promise<void> {
    const r = await call('GET', 'history', `&visitorId=${visitorId}`)
    if (!r) return
    if (r.status === 404) return stop(EMBED_COPY.cap)
    if (r.status !== 200 || !Array.isArray(r.json.items)) return
    const got = r.json.items.map(asItem).filter((i): i is VisitorItem => i !== null)
    // On open the visitor may already have typed: older items go above theirs. After a reconnect, anything missed is newer.
    add(got, initial ? 'start' : 'end')
  }

  function onEvent(e: { event: string; data: string }): void {
    if (e.event === 'typing') return setTyping(true)
    if (e.event === 'idle') return setTyping(false)
    if (e.event === 'closed') return stop(EMBED_COPY.cap)
    if (e.event !== 'item') return
    let item: VisitorItem | null = null
    try {
      item = asItem(JSON.parse(e.data))
    } catch {
      item = null
    }
    if (!item) return
    const fresh = add([item])
    if (fresh.length > 0 && item.role !== 'visitor' && !isOpen) bubble.classList.add('unread')
  }

  async function runStream(): Promise<void> {
    let attempt = 0
    let first = true
    while (!stopped) {
      streamCtl = new AbortController()
      let gotEvent = false
      let openedAt = 0
      let limited = false
      try {
        const res = await fetch(`${base}/api/embed/stream?${q}&visitorId=${visitorId}`, {
          credentials: 'omit',
          headers: { Accept: 'text/event-stream' },
          signal: streamCtl.signal
        })
        if (res.status === 404) return stop(EMBED_COPY.cap) // readable only same-origin
        limited = res.status === 429
        if (!res.ok || !res.body) throw new Error('stream')
        openedAt = Date.now()
        // A dropped stream may have missed items and the `idle` that ended a turn: ask again, the server says `typing` if one runs.
        setTyping(false)
        if (!first) void loadHistory(false)
        first = false
        const reader = res.body.getReader()
        const dec = new TextDecoder()
        const feed = sseParser((e) => {
          gotEvent = true
          onEvent(e)
        })
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          feed(dec.decode(value, { stream: true }))
        }
      } catch {
        streamCtl.abort() // also closes the body when the parser refused what it read
      }
      if (stopped) return
      // Healthy = an event arrived, or it stayed up long enough to have had a ping: a server that answers 200 and hangs up is not.
      if (gotEvent || (openedAt > 0 && Date.now() - openedAt >= STABLE_MS)) {
        attempt = 0
        failures = 0
      } else if (!limited) failures++
      if (shouldGiveUp(failures)) return stop(EMBED_COPY.cap)
      await sleep(nextDelay(attempt++))
    }
  }

  async function begin(): Promise<void> {
    if (started) return
    started = true
    if (!cfg.open) return stop(EMBED_COPY.cap)
    await loadHistory(true)
    if (!stopped) void runStream()
  }

  async function postMessage(text: string): Promise<void> {
    // One id for every try: if an answer was lost the server knows it already has this message.
    const clientId = randomId()
    let last: Awaited<ReturnType<typeof call>> = null
    for (let attempt = 0; attempt < POST_TRIES; attempt++) {
      const r = (last = await call('POST', 'messages', '', { k: key, visitorId, text, clientId }))
      if (r) failures = 0 // the server answered: whatever it said, it is reachable
      // A stream that gave up while this was in flight has set the cap notice: nothing here may wipe it.
      if (r && r.status === 202) {
        if (!stopped) say('')
        add([{ id: typeof r.json.messageId === 'string' ? r.json.messageId : clientId, role: 'visitor', text, at: Date.now() }])
        return
      }
      if (r && r.status === 404) return stop(EMBED_COPY.cap)
      if (r && r.status === 429) {
        if (stopped) return
        const until = r.json.until
        const copy = typeof r.json.error === 'string' ? r.json.error : EMBED_COPY.busy
        if (!input.value) input.value = text
        if (typeof until === 'number' && Number.isFinite(until)) lock(until, copy)
        else say(copy)
        return
      }
      const transient = r === null || r.status >= 500 || r.status === 408
      if (!transient) break
      if (attempt < POST_TRIES - 1) await sleep(nextDelay(attempt))
    }
    // A whole series lost at the network level counts toward giving up (see `failures`).
    if (stopped) return
    if (last === null && shouldGiveUp(++failures)) return stop(EMBED_COPY.cap)
    say(EMBED_COPY.error)
    if (!input.value) input.value = text
  }

  async function send(): Promise<void> {
    const text = input.value.trim()
    if (!text || busy || stopped || lockTimer !== undefined) return
    busy = true
    input.value = ''
    fit()
    sendBtn.disabled = true
    try {
      await postMessage(text)
    } finally {
      busy = false
      syncInput()
      fit()
    }
  }

  async function askHuman(): Promise<void> {
    if (stopped) return
    // The server knows a visitor only once they have written: asking first would be a 404, which this page reads as "switched off".
    if (!items.some((i) => i.role === 'visitor')) return say(ASK_FIRST)
    humanBtn.disabled = true
    const r = await call('POST', 'human', '', { k: key, visitorId })
    if (r && r.status === 404) return stop(EMBED_COPY.cap)
    if (r && r.status === 200 && typeof r.json.message === 'string') note(r.json.message)
    else say(EMBED_COPY.error)
    syncInput()
  }

  // ---- Events
  function fit(): void {
    input.style.height = 'auto'
    // A scrollbar only once the text is past the cap: below it, one empty line showed spinner arrows.
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`
    input.style.overflowY = input.scrollHeight > 120 ? 'auto' : 'hidden'
  }
  function setOpen(on: boolean): void {
    isOpen = on
    panel.hidden = !on
    wrap.classList.toggle('open', on)
    bubble.setAttribute('aria-expanded', String(on))
    bubble.setAttribute('aria-label', on ? 'Close chat' : 'Open chat')
    if (on) {
      bubble.classList.remove('unread')
      void begin()
      toBottom()
      if (!input.disabled) input.focus()
    } else bubble.focus()
  }

  bubble.addEventListener('click', () => setOpen(!isOpen))
  closeBtn.addEventListener('click', () => setOpen(false))
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      setOpen(false)
    }
  })
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    void send()
  })
  input.addEventListener('input', fit)
  input.addEventListener('keydown', (e) => {
    // Enter sends, Shift+Enter is a new line; Enter that confirms an IME choice is not a send.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      void send()
    }
  })
  humanBtn.addEventListener('click', () => void askHuman())
  // A laptop that was offline for a couple of minutes counted every try as a failure: back on the network it starts again from none.
  window.addEventListener('online', () => {
    failures = 0
  })
}

const script = currentScript()
if (script) void start(script)

// Computer use on "My computer": each agent's pointer on the user's own screen. The agent borrows the real pointer only
// for the instant of an action, with the real cursor hidden, so this draws what the user sees: an arrow in the agent's
// color and, like a tooltip beside it, the agent's name with a Stop that stops that chat. The arrow ignores the mouse so
// clicks pass through it; neither window takes focus, and neither page runs script: Stop is a link the window catches
// before navigating. Both pages are titled CURSOR_TITLE, which the server leaves out of the agent's window list.
import { BrowserWindow, screen } from 'electron'
import { AGENT_CURSOR_TITLE, type DesktopCursor } from '@zumibot/shared/desktop'

const CURSOR_TITLE = AGENT_CURSOR_TITLE
const OFFSET = { x: 20, y: 24 }
// The arrow's tip sits this far into its window, leaving room for the click sparks above and left of it.
const TIP = { x: 14, y: 14 }
const ARROW = 44
const HEIGHT = 30
const GLIDE_MS = 200
const STOP_URL = 'zumibot-stop:'
const HIDE_MS = 400
// The finish: the arrow turns into a check that draws itself, then everything fades; the windows close after it.
const DONE_MS = 1500

type Tag = {
  win: BrowserWindow
  arrow: BrowserWindow
  chatId: string
  x: number
  y: number
  color: string | null
  glide?: ReturnType<typeof setInterval>
  spark?: ReturnType<typeof setTimeout>
  hide?: ReturnType<typeof setTimeout>
  done?: boolean // the arrow shows the finish check, so the next action loads the arrow again
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
// Readable text on the agent's color: dark text on light colors.
function ink(hex: string): string {
  const n = parseInt(hex.slice(1), 16)
  const l = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)
  return l > 160 ? '#111' : '#fff'
}
export function tagWidth(agent: string): number {
  return Math.min(320, 96 + Math.round([...agent].length * 7.2))
}
export function tagHtml(agent: string, color: string | null): string {
  const bg = color ?? '#3b82f6'
  const fg = ink(bg)
  // No script, no remote resource: a CSP that allows inline style only.
  return `<!doctype html><html><head><meta charset="utf-8"><title>${CURSOR_TITLE}</title><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>
html,body{margin:0;background:transparent;overflow:hidden;font:600 12px system-ui,sans-serif;user-select:none}
.t{display:inline-flex;align-items:center;gap:6px;height:${HEIGHT - 6}px;margin:3px;padding:0 4px 0 10px;border-radius:12px;background:${bg};color:${fg};box-shadow:0 1px 4px rgba(0,0,0,.35);white-space:nowrap}
.n{max-width:220px;overflow:hidden;text-overflow:ellipsis}
a{color:${fg};text-decoration:none;font-weight:700;padding:2px 7px;border-radius:8px;background:rgba(0,0,0,.18)}
a:hover{background:rgba(0,0,0,.32)}
</style></head><body><div class="t"><span class="n">${esc(agent)}</span><a href="${STOP_URL}" title="Stop this agent">Stop</a></div></body></html>`
}

/**
 * The agent's cursor: a notched arrow in its color, tip at TIP. It circles a tiny loop the whole time it is shown, so the
 * user sees the agent is working even while it stands still; `clicked` adds a one-time burst of sparks at the tip.
 * CSS only: the page runs no script.
 */
export function arrowHtml(color: string | null, clicked = false): string {
  const bg = color ?? '#3b82f6'
  const { x, y } = TIP
  const sparks = clicked
    ? `<g class="s" stroke="${bg}" stroke-width="2.4" stroke-linecap="round">` +
      [200, 245, 290]
        .map((deg) => {
          const r = (deg * Math.PI) / 180,
            c = Math.cos(r),
            si = Math.sin(r)
          const f = (n: number) => n.toFixed(1)
          return `<line x1="${f(x + c * 5)}" y1="${f(y + si * 5)}" x2="${f(x + c * 11)}" y2="${f(y + si * 11)}"/>`
        })
        .join('') +
      '</g>'
    : ''
  return `<!doctype html><html><head><meta charset="utf-8"><title>${CURSOR_TITLE}</title><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>
html,body{margin:0;background:transparent;overflow:hidden}
.a{animation:orbit 1.2s linear infinite}
@keyframes orbit{0.0%{transform:translate(2.00px,0.00px)}8.3%{transform:translate(1.73px,1.00px)}16.7%{transform:translate(1.00px,1.73px)}25.0%{transform:translate(0.00px,2.00px)}33.3%{transform:translate(-1.00px,1.73px)}41.7%{transform:translate(-1.73px,1.00px)}50.0%{transform:translate(-2.00px,0.00px)}58.3%{transform:translate(-1.73px,-1.00px)}66.7%{transform:translate(-1.00px,-1.73px)}75.0%{transform:translate(-0.00px,-2.00px)}83.3%{transform:translate(1.00px,-1.73px)}91.7%{transform:translate(1.73px,-1.00px)}100.0%{transform:translate(2.00px,-0.00px)}}
.s{transform-origin:${x}px ${y}px;animation:burst .55s ease-out forwards}
@keyframes burst{0%{opacity:0;transform:scale(.4)}35%{opacity:1;transform:scale(1)}100%{opacity:0;transform:scale(1.25)}}
@media (prefers-reduced-motion:reduce){.a{animation:none}}
</style></head><body><svg xmlns="http://www.w3.org/2000/svg" width="${ARROW}" height="${ARROW}" viewBox="0 0 ${ARROW} ${ARROW}">${sparks}<path class="a" d="M${x} ${y} L${x + 20.5} ${y + 14.2} L${x + 9.8} ${y + 14.4} L${x + 5} ${y + 26} Z" fill="${bg}" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg></body></html>`
}

/**
 * The turn's end: the arrow stops circling and shrinks away while a check in the agent's color pops in where it stood and
 * draws itself, then the whole cursor fades. CSS only, like the arrow.
 */
export function doneHtml(color: string | null): string {
  const bg = color ?? '#3b82f6'
  const { x, y } = TIP
  const cx = x + 10,
    cy = y + 10
  return `<!doctype html><html><head><meta charset="utf-8"><title>${CURSOR_TITLE}</title><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>
html,body{margin:0;background:transparent;overflow:hidden}
svg{animation:fade .45s ease-in 1s forwards}
.a{transform-origin:${x}px ${y}px;animation:out .25s ease-in forwards}
.c{transform-origin:${cx}px ${cy}px;transform:scale(0);animation:pop .35s cubic-bezier(.3,1.6,.6,1) .15s forwards}
.k{stroke-dasharray:20;stroke-dashoffset:20;animation:draw .3s ease-out .4s forwards}
@keyframes out{to{opacity:0;transform:scale(.3)}}
@keyframes pop{to{transform:scale(1)}}
@keyframes draw{to{stroke-dashoffset:0}}
@keyframes fade{to{opacity:0;transform:translateY(-4px)}}
@media (prefers-reduced-motion:reduce){.a{animation:none;opacity:0}.c{animation:none;transform:none}.k{animation:none;stroke-dashoffset:0}svg{animation:none}}
</style></head><body><svg xmlns="http://www.w3.org/2000/svg" width="${ARROW}" height="${ARROW}" viewBox="0 0 ${ARROW} ${ARROW}"><path class="a" d="M${x} ${y} L${x + 20.5} ${y + 14.2} L${x + 9.8} ${y + 14.4} L${x + 5} ${y + 26} Z" fill="${bg}" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/><g class="c"><circle cx="${cx}" cy="${cy}" r="11" fill="${bg}" stroke="#fff" stroke-width="1.6"/><path class="k" d="M${cx - 5} ${cy + 0.5} L${cx - 1.5} ${cy + 4} L${cx + 5.5} ${cy - 3.5}" fill="none" stroke="${ink(bg)}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></g></svg></body></html>`
}

const page = (html: string) => `data:text/html;charset=utf-8,${encodeURIComponent(html)}`

/** One cursor per server view and agent; `onStop` gets the chat whose turn moved the pointer last. */
export function createAgentCursors(o: { onStop(viewId: string, chatId: string): void }) {
  const tags = new Map<string, Tag>()
  const keyOf = (viewId: string, agent: string) => `${viewId}\n${agent}`
  const place = (tag: Tag, x: number, y: number) => {
    if (tag.win.isDestroyed()) return
    const p = screen.screenToDipPoint({ x: Math.round(x), y: Math.round(y) })
    tag.win.setPosition(Math.round(p.x) + OFFSET.x, Math.round(p.y) + OFFSET.y, false)
    if (!tag.arrow.isDestroyed()) tag.arrow.setPosition(Math.round(p.x) - TIP.x, Math.round(p.y) - TIP.y, false)
  }
  const close = (key: string) => {
    const tag = tags.get(key)
    if (!tag) return
    tags.delete(key)
    if (tag.glide) clearInterval(tag.glide)
    if (tag.hide) clearTimeout(tag.hide)
    if (tag.spark) clearTimeout(tag.spark)
    if (!tag.win.isDestroyed()) tag.win.destroy()
    if (!tag.arrow.isDestroyed()) tag.arrow.destroy()
  }
  // The click lands once the cursor has arrived (the agent waits the same glide), and the sparks show then.
  const sparkLater = (tag: Tag, action: DesktopCursor['action']) => {
    if (tag.spark) clearTimeout(tag.spark)
    tag.spark = undefined
    if (action !== 'click' && action !== 'drag') return
    tag.spark = setTimeout(() => {
      tag.spark = undefined
      if (!tag.arrow.isDestroyed()) void tag.arrow.loadURL(page(arrowHtml(tag.color, true))).catch(() => undefined)
    }, GLIDE_MS)
  }
  const overlay = (width: number, height: number, html: string): BrowserWindow => {
    const win = new BrowserWindow({
      width,
      height,
      title: CURSOR_TITLE,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, spellcheck: false }
    })
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setVisibleOnAllWorkspaces(true)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    void win.loadURL(page(html)).catch(() => undefined)
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.showInactive()
    })
    return win
  }
  const create = (viewId: string, c: DesktopCursor): Tag => {
    const arrow = overlay(ARROW, ARROW, arrowHtml(c.color))
    // Clicks at the agent's point go through its arrow to the window below.
    arrow.setIgnoreMouseEvents(true)
    arrow.webContents.on('will-navigate', (e) => e.preventDefault())
    const win = overlay(tagWidth(c.agent), HEIGHT, tagHtml(c.agent, c.color))
    const tag: Tag = { win, arrow, color: c.color, chatId: c.chatId, x: c.x, y: c.y }
    // Stop is the only link; any other navigation (there is none) is refused too.
    win.webContents.on('will-navigate', (e, url) => {
      e.preventDefault()
      if (url === STOP_URL) o.onStop(viewId, tag.chatId)
    })
    place(tag, c.x, c.y)
    return tag
  }
  return {
    show(viewId: string, c: DesktopCursor): void {
      const key = keyOf(viewId, c.agent)
      if (c.action === 'hide') {
        const tag = tags.get(key)
        if (!tag || tag.hide) return
        // A short wait first: a release and the turn's end come together, and a next action may follow at once.
        tag.hide = setTimeout(() => {
          if (tag.spark) clearTimeout(tag.spark)
          tag.spark = undefined
          tag.done = true
          if (!tag.arrow.isDestroyed()) void tag.arrow.loadURL(page(doneHtml(tag.color))).catch(() => undefined)
          // The name stays until the check has faded; both windows close together.
          tag.hide = setTimeout(() => close(key), DONE_MS)
        }, HIDE_MS)
        return
      }
      let tag = tags.get(key)
      if (tag?.hide) {
        clearTimeout(tag.hide)
        tag.hide = undefined
      }
      if (tag?.done) {
        tag.done = false
        if (!tag.arrow.isDestroyed()) void tag.arrow.loadURL(page(arrowHtml(tag.color))).catch(() => undefined)
      }
      if (!tag) {
        tags.set(key, (tag = create(viewId, c)))
        sparkLater(tag, c.action)
        return
      }
      tag.chatId = c.chatId
      sparkLater(tag, c.action)
      // The pointer glides; the tag follows over the same short time instead of jumping.
      if (tag.glide) clearInterval(tag.glide)
      const from = { x: tag.x, y: tag.y },
        start = Date.now(),
        t = tag
      t.x = c.x
      t.y = c.y
      // On its way the tooltip can pass over the very point the agent is about to click.
      if (!t.win.isDestroyed()) t.win.setIgnoreMouseEvents(true)
      t.glide = setInterval(() => {
        const k = Math.min(1, (Date.now() - start) / GLIDE_MS)
        place(t, from.x + (c.x - from.x) * k, from.y + (c.y - from.y) * k)
        if (k >= 1 && t.glide) {
          clearInterval(t.glide)
          t.glide = undefined
          if (!t.win.isDestroyed()) t.win.setIgnoreMouseEvents(false)
        }
      }, 16)
    },
    /** A server view went away (switched, removed, reloaded): its tags go with it. */
    closeView(viewId: string): void {
      for (const key of [...tags.keys()]) if (key.startsWith(`${viewId}\n`)) close(key)
    },
    closeAll(): void {
      for (const key of [...tags.keys()]) close(key)
    }
  }
}

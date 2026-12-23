// The snow: flakes falling behind the page's content, and snow piling up on the top edge of panels, which a click and
// drag brushes off. Self-contained (no imports): the sign-in pages load it as backend/src/http/login/snow.js, which
// `npm run gen:login-snow -w @zumibot/frontend` makes from this file (a test fails when it is stale).

// ---- the preference ----

// Per browser, in localStorage, so the sign-in pages (same origin, no app code) read it too.
export const SNOW_KEY = 'zumibot-snow'

/** On unless this browser turned it off. */
export const snowOn = (stored: string | null): boolean => stored !== 'off'

export const snowValue = (on: boolean): string => (on ? 'on' : 'off')

/** This browser's choice (Settings, Appearance); on when storage is blocked. */
export function snowEnabled(): boolean {
  try {
    return snowOn(localStorage.getItem(SNOW_KEY))
  } catch {
    return true
  }
}

const reducedMotion = (): boolean => typeof window === 'undefined' || window.matchMedia('(prefers-reduced-motion: reduce)').matches

// Dark text means a light theme.
function lightPage(): boolean {
  const m = /(\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(document.body).color)
  if (!m) return false
  return 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]) < 128
}

// ---- falling flakes ----

type Flake = { x: number; y: number; r: number; vy: number; sway: number; phase: number; alpha: number }

const AREA_PER_FLAKE = 9000
const MAX_FLAKES = 260

/** Phases for windAt, picked once per page so each page's wind differs. */
export type WindPhases = [number, number, number]

/** The wind at t seconds, in px/s, + to the right: slow swells and quicker gusts, turning left and right, about 40 at
 *  its strongest, so flakes drift slowly to moderately but never race sideways. */
export function windAt(t: number, p: WindPhases): number {
  return 20 * Math.sin(t / 23 + p[0]) + 13 * Math.sin(t / 9.7 + p[1]) + 6 * Math.sin(t / 4.1 + p[2])
}

/** Flakes in host (fixed under the whole page without one), at z-index -1: over the background, under the content. */
export function startSnow(host?: HTMLElement): () => void {
  if (reducedMotion()) return () => {}
  const canvas = document.createElement('canvas')
  canvas.className = 'snow-layer'
  canvas.setAttribute('aria-hidden', 'true')
  const at = host ? 'absolute' : 'fixed'
  Object.assign(canvas.style, { position: at, inset: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '-1' })
  ;(host ?? document.body).appendChild(canvas)
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    canvas.remove()
    return () => {}
  }

  let w = 0
  let h = 0
  let flakes: Flake[] = []
  const make = (y: number): Flake => ({
    x: Math.random() * w,
    y,
    r: 0.6 + Math.random() * 1.5,
    vy: 12 + Math.random() * 28,
    sway: 6 + Math.random() * 14,
    phase: Math.random() * Math.PI * 2,
    alpha: 0.35 + Math.random() * 0.5
  })
  const resize = () => {
    const dpr = window.devicePixelRatio || 1
    w = host ? host.clientWidth : window.innerWidth
    h = host ? host.clientHeight : window.innerHeight
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const want = Math.min(MAX_FLAKES, Math.round((w * h) / AREA_PER_FLAKE))
    flakes = flakes.slice(0, want)
    while (flakes.length < want) flakes.push(make(Math.random() * h))
  }
  resize()
  const watch = host ? new ResizeObserver(resize) : null
  if (watch && host) watch.observe(host)
  else window.addEventListener('resize', resize)

  // White on a dark page, pale blue on a light one, where white would not show. Read once a second, so a theme switch
  // follows.
  let color = ''
  let colorAt = -Infinity
  let last = performance.now()
  let raf = 0
  const phases: WindPhases = [Math.random() * 6.3, Math.random() * 6.3, Math.random() * 6.3]
  const frame = (now: number) => {
    const dt = Math.max(0, Math.min(0.1, (now - last) / 1000))
    last = now
    if (now - colorAt > 1000) {
      color = lightPage() ? '#9fb3d1' : '#ffffff'
      colorAt = now
    }
    ctx.clearRect(0, 0, w, h)
    ctx.fillStyle = color
    const t = now / 1000
    const wind = windAt(t, phases)
    for (const f of flakes) {
      f.y += f.vy * dt
      // Nearer (faster) flakes take more of the wind; off one side, back in on the other.
      f.x += wind * (0.5 + f.vy / 40) * dt
      if (f.x < -30) f.x += w + 60
      else if (f.x > w + 30) f.x -= w + 60
      if (f.y - f.r > h) Object.assign(f, make(-f.r))
      const x = f.x + Math.sin(t * 0.6 + f.phase) * f.sway
      ctx.globalAlpha = f.alpha
      ctx.beginPath()
      ctx.arc(x, f.y, f.r, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1
    raf = requestAnimationFrame(frame)
  }
  raf = requestAnimationFrame(frame)

  return () => {
    cancelAnimationFrame(raf)
    watch?.disconnect()
    window.removeEventListener('resize', resize)
    canvas.remove()
  }
}

// ---- pile math (pure) ----

/** Width of one column of a pile, in px. */
export const PILE_COL = 4
/** Seconds a pile takes to grow to its full height, about. */
export const PILE_FILL_SECONDS = 360

export type Rand = () => number

/** The most snow each column may hold: gentle random waves under rounded ends, up to maxH. */
export function pileCap(width: number, maxH: number, rand: Rand): number[] {
  const n = Math.max(2, Math.ceil(width / PILE_COL) + 1)
  const waves = [0, 1, 2].map((k) => ({
    f: [0.5, 1.4, 3][k] + rand() * [0.8, 1.4, 2][k],
    p: rand() * Math.PI * 2,
    a: [0.22, 0.12, 0.05][k]
  }))
  const cap: number[] = []
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1)
    let v = 0.68
    for (const w of waves) v += w.a * Math.sin(Math.PI * 2 * w.f * t + w.p)
    // Rounded ends: a quarter circle over the last stretch of each side.
    const e = Math.min(t, 1 - t) * width
    const round = maxH * 0.55
    const ends = e >= round ? 1 : Math.sqrt(Math.max(0, 1 - Math.pow(1 - e / round, 2)))
    cap.push(maxH * Math.min(1, Math.max(0.3, v)) * ends)
  }
  return cap
}

/** Adds a soft mound of snow around column at, never past the cap. */
export function deposit(h: number[], cap: number[], at: number, amount: number, spread: number): void {
  const from = Math.max(0, Math.floor(at - spread * 2))
  const to = Math.min(h.length - 1, Math.ceil(at + spread * 2))
  for (let i = from; i <= to; i++) {
    const d = (i - at) / spread
    h[i] = Math.min(cap[i], h[i] + amount * Math.exp(-d * d))
  }
}

/** One growth step of dt seconds: a few mounds at random places, so the whole pile fills in PILE_FILL_SECONDS. */
export function grow(h: number[], cap: number[], dt: number, rand: Rand): void {
  let room = 0
  for (let i = 0; i < h.length; i++) room += cap[i]
  const volume = (room / PILE_FILL_SECONDS) * Math.max(0, dt) * 1.6
  const drops = 1 + Math.floor(rand() * 3)
  for (let k = 0; k < drops; k++) {
    const spread = 2 + rand() * 6
    const amount = volume / drops / (spread * Math.sqrt(Math.PI))
    deposit(h, cap, rand() * (h.length - 1), amount, spread)
  }
  // Snow settles: a dip between higher neighbours fills toward them, so the top stays a soft drift, not a row of bumps.
  // Only up, so the peaks still reach the cap.
  const k = Math.min(0.5, Math.max(0, dt) * 2)
  let prev = h[0]
  for (let i = 1; i < h.length - 1; i++) {
    const here = h[i]
    const mid = (prev + h[i + 1]) / 2
    if (mid > here) h[i] = Math.min(cap[i], here + k * (mid - here))
    prev = here
  }
}

/** Snow cut away by a brush at column at, radius r columns, down to floor px high (none under the brush's middle).
 *  Returns how much was removed per column, for the flying bits. */
export function brushOff(h: number[], at: number, r: number, floor: number): number[] {
  const removed = h.map(() => 0)
  const from = Math.max(0, Math.floor(at - r))
  const to = Math.min(h.length - 1, Math.ceil(at + r))
  for (let i = from; i <= to; i++) {
    const d = Math.abs(i - at) / r
    if (d > 1) continue
    const keep = Math.max(0, floor) + d * d * Math.max(0, h[i] - floor)
    if (h[i] > keep) {
      removed[i] = h[i] - keep
      h[i] = keep
    }
  }
  return removed
}

/** A column's height read between columns, for the drawn edge and hit tests. */
export function heightAt(h: number[], x: number): number {
  if (x <= 0) return h[0] ?? 0
  if (x >= h.length - 1) return h[h.length - 1] ?? 0
  const i = Math.floor(x)
  return h[i] + (h[i + 1] - h[i]) * (x - i)
}

// ---- piles on panels ----

/** Panels snow piles on: a selector and the tallest pile, in px. */
export type PileSpec = { selector: string; maxH: number }

type Pile = { cap: number[]; h: number[]; width: number; seen: number }
type Shown = { el: Element; pile: Pile; left: number; top: number; width: number; clip: DOMRect | null; visible: boolean }
type Bit = { x: number; y: number; vx: number; vy: number; r: number; life: number; age: number }

// How far a pile reaches down over its panel's top edge, px.
const OVERLAP = 7
const BRUSH = 26

/** Piles held by place, so a panel that is drawn again (the composer on another chat) keeps its snow. */
const piles = new Map<string, Pile>()

function scrollClip(el: Element): DOMRect | null {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY
    if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') return p.getBoundingClientRect()
  }
  return null
}

// Something drawn over the pile's place (a menu, a dialog, a popover) hides it.
function covered(el: Element, left: number, top: number, width: number, maxH: number): boolean {
  const probe = document.elementFromPoint(left + width / 2, top + 3)
  if (probe && probe !== el && !el.contains(probe)) return true
  for (const o of document.querySelectorAll('[role="menu"], [role="listbox"], [role="dialog"], [role="tooltip"], .modal-backdrop')) {
    const r = o.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) continue
    if (r.left < left + width && r.right > left && r.top < top + OVERLAP && r.bottom > top - maxH) return true
  }
  return false
}

/** Snow piling up on the panels matched by specs, over the page, and brushed off with a click and drag. */
export function startPiles(specs: PileSpec[]): () => void {
  if (reducedMotion() || specs.length === 0) return () => {}
  const canvas = document.createElement('canvas')
  canvas.className = 'snow-piles'
  canvas.setAttribute('aria-hidden', 'true')
  Object.assign(canvas.style, { position: 'fixed', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '40' })
  document.body.appendChild(canvas)
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    canvas.remove()
    return () => {}
  }
  let vw = 0
  let vh = 0
  const resize = () => {
    const dpr = window.devicePixelRatio || 1
    vw = window.innerWidth
    vh = window.innerHeight
    canvas.width = Math.round(vw * dpr)
    canvas.height = Math.round(vh * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }
  resize()
  window.addEventListener('resize', resize)

  // A faint grain, so the snow is not a flat fill.
  const grain = document.createElement('canvas')
  grain.width = grain.height = 96
  const g = grain.getContext('2d')
  if (g) {
    for (let k = 0; k < 900; k++) {
      g.fillStyle = Math.random() < 0.5 ? 'rgba(120,130,150,0.10)' : 'rgba(255,255,255,0.35)'
      g.fillRect(Math.random() * 96, Math.random() * 96, 1, 1)
    }
  }
  const grainFill = ctx.createPattern(grain, 'repeat')

  let shown: Shown[] = []
  let scanAt = -Infinity
  const scan = (now: number) => {
    scanAt = now
    const next: Shown[] = []
    for (const spec of specs) {
      for (const el of document.querySelectorAll(spec.selector)) {
        const r = el.getBoundingClientRect()
        if (r.width < 40 || r.height === 0 || r.bottom < 0 || r.top > vh) continue
        const maxH = Math.min(spec.maxH, r.width * 0.16)
        const key = `${spec.selector}:${Math.round(r.left)}:${Math.round(r.width)}`
        let pile = piles.get(key)
        if (!pile) {
          const cap = pileCap(r.width, maxH, Math.random)
          pile = { cap, h: cap.map(() => 0), width: r.width, seen: now }
          piles.set(key, pile)
        }
        pile.seen = now
        next.push({
          el,
          pile,
          left: r.left,
          top: r.top,
          width: r.width,
          clip: scrollClip(el),
          visible: !covered(el, r.left, r.top, r.width, maxH)
        })
      }
    }
    shown = next
    // Places no longer drawn (a resize moves every panel) are dropped once there are many.
    if (piles.size > 40) {
      const old = [...piles.entries()].sort((a, b) => a[1].seen - b[1].seen).slice(0, piles.size - 40)
      for (const [k] of old) piles.delete(k)
    }
  }

  // Where a point falls on a shown pile: the pile and its column, or null.
  const hit = (x: number, y: number): { s: Shown; col: number } | null => {
    for (const s of shown) {
      if (!s.visible || x < s.left - 4 || x > s.left + s.width + 4) continue
      const col = (x - s.left) / PILE_COL
      const top = s.top - heightAt(s.pile.h, col)
      if (y >= top - 6 && y <= s.top + OVERLAP && heightAt(s.pile.h, col) > 1.5) return { s, col }
    }
    return null
  }

  let bits: Bit[] = []
  let brushing = false
  let lastX = 0
  let lastY = 0
  // The page's cursor while over a pile (grab) or brushing (grabbing); '' gives it back.
  let cursor = ''
  const setCursor = (next: string) => {
    if (next === cursor) return
    cursor = next
    document.documentElement.style.cursor = next
  }
  const sweep = (x: number, y: number) => {
    const vx = x - lastX
    const vy = y - lastY
    // Along the stroke, not just its ends, so a quick drag leaves no islands.
    const steps = Math.max(1, Math.ceil(Math.hypot(vx, vy) / 6))
    for (let k = 1; k <= steps; k++) {
      const px = lastX + (vx * k) / steps
      const py = lastY + (vy * k) / steps
      for (const s of shown) {
        if (!s.visible || px < s.left - BRUSH || px > s.left + s.width + BRUSH) continue
        if (py > s.top + OVERLAP + BRUSH || py < s.top - Math.max(...s.pile.h) - BRUSH) continue
        const removed = brushOff(s.pile.h, (px - s.left) / PILE_COL, BRUSH / PILE_COL, s.top - py - BRUSH * 0.5)
        removed.forEach((amount, i) => {
          if (amount < 0.5 || bits.length > 900) return
          const n = Math.min(4, Math.ceil(amount / 6))
          for (let b = 0; b < n; b++) {
            bits.push({
              x: s.left + i * PILE_COL + (Math.random() - 0.5) * PILE_COL,
              y: s.top - s.pile.h[i] - Math.random() * amount,
              vx: vx * 18 + (Math.random() - 0.5) * 140,
              vy: Math.min(0, vy * 12) - 60 - Math.random() * 160,
              r: 0.8 + Math.random() * 2.2,
              life: 0.7 + Math.random() * 0.8,
              age: 0
            })
          }
        })
      }
    }
  }
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return
    if (!hit(e.clientX, e.clientY)) return
    // The drag is the brush's: no text selection, no focus moving under it.
    e.preventDefault()
    brushing = true
    lastX = e.clientX
    lastY = e.clientY
    setCursor('grabbing')
    sweep(e.clientX, e.clientY)
  }
  const onMove = (e: PointerEvent) => {
    if (brushing) {
      sweep(e.clientX, e.clientY)
      lastX = e.clientX
      lastY = e.clientY
      return
    }
    setCursor(hit(e.clientX, e.clientY) ? 'grab' : '')
  }
  const onUp = (e: PointerEvent) => {
    if (!brushing) return
    brushing = false
    setCursor(hit(e.clientX, e.clientY) ? 'grab' : '')
  }
  window.addEventListener('pointerdown', onDown, true)
  window.addEventListener('pointermove', onMove, true)
  window.addEventListener('pointerup', onUp, true)
  window.addEventListener('pointercancel', onUp, true)

  const drawPile = (s: Shown, light: boolean) => {
    const { h } = s.pile
    let i = 0
    while (i < h.length) {
      while (i < h.length && h[i] < 0.8) i++
      if (i >= h.length) break
      const start = i
      while (i < h.length && h[i] >= 0.8) i++
      const end = i - 1
      const x = (c: number) => s.left + c * PILE_COL
      const base = (c: number) => s.top + Math.min(OVERLAP, h[c] * 0.6) + Math.sin(c * 0.7) * 0.8
      ctx.beginPath()
      ctx.moveTo(x(start) - 1, base(start))
      ctx.lineTo(x(start) - 1, s.top - h[start])
      for (let c = start; c < end; c++) {
        const mx = (x(c) + x(c + 1)) / 2
        const my = s.top - (h[c] + h[c + 1]) / 2
        ctx.quadraticCurveTo(x(c), s.top - h[c], mx, my)
      }
      ctx.lineTo(x(end) + 1, s.top - h[end])
      ctx.lineTo(x(end) + 1, base(end))
      for (let c = end; c >= start; c--) ctx.lineTo(x(c), base(c))
      ctx.closePath()
      const tall = Math.max(...h.slice(start, end + 1))
      const fill = ctx.createLinearGradient(0, s.top - tall, 0, s.top + OVERLAP)
      fill.addColorStop(0, light ? '#ffffff' : '#f3f3f1')
      fill.addColorStop(1, light ? '#e3e9f2' : '#d9d9d5')
      ctx.shadowColor = light ? 'rgba(60,80,110,0.25)' : 'rgba(0,0,0,0.45)'
      ctx.shadowBlur = 6
      ctx.shadowOffsetY = 2
      ctx.fillStyle = fill
      ctx.fill()
      ctx.shadowColor = 'transparent'
      if (grainFill) {
        ctx.fillStyle = grainFill
        ctx.fill()
      }
      if (light) {
        ctx.strokeStyle = 'rgba(120,140,170,0.35)'
        ctx.lineWidth = 1
        ctx.stroke()
      }
    }
  }

  let last = performance.now()
  let light = false
  let lightAt = -Infinity
  let raf = 0
  const frame = (now: number) => {
    const dt = Math.max(0, Math.min(0.1, (now - last) / 1000))
    last = now
    if (now - scanAt > 400) scan(now)
    else
      for (const s of shown) {
        // Cheap enough every frame, and a scroll or a growing composer moves the panel.
        const r = s.el.getBoundingClientRect()
        s.left = r.left
        s.top = r.top
      }
    if (now - lightAt > 1000) {
      light = lightPage()
      lightAt = now
    }
    for (const s of shown) if (!brushing) grow(s.pile.h, s.pile.cap, dt, Math.random)
    ctx.clearRect(0, 0, vw, vh)
    for (const s of shown) {
      if (!s.visible) continue
      ctx.save()
      if (s.clip) {
        ctx.beginPath()
        ctx.rect(s.clip.left, s.clip.top, s.clip.width, s.clip.height)
        ctx.clip()
      }
      drawPile(s, light)
      ctx.restore()
    }
    if (bits.length) {
      ctx.fillStyle = light ? '#dfe6f0' : '#f5f5f3'
      bits = bits.filter((b) => (b.age += dt) < b.life && b.y < vh + 10)
      for (const b of bits) {
        b.vy += 700 * dt
        b.vx *= 1 - 1.5 * dt
        b.x += b.vx * dt
        b.y += b.vy * dt
        ctx.globalAlpha = Math.max(0, 1 - b.age / b.life)
        ctx.beginPath()
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalAlpha = 1
    }
    raf = requestAnimationFrame(frame)
  }
  raf = requestAnimationFrame(frame)

  return () => {
    cancelAnimationFrame(raf)
    window.removeEventListener('resize', resize)
    window.removeEventListener('pointerdown', onDown, true)
    window.removeEventListener('pointermove', onMove, true)
    window.removeEventListener('pointerup', onUp, true)
    window.removeEventListener('pointercancel', onUp, true)
    setCursor('')
    canvas.remove()
  }
}

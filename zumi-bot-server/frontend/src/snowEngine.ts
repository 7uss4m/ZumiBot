// The snow: flakes falling behind the page's content, and snow piling up on the top edge of panels, which the
// pointer brushes off as it passes. Self-contained (no imports): the sign-in pages load it as
// backend/src/http/login/snow.js, which `npm run gen:login-snow -w @zumibot/frontend` makes from this file (a test
// fails when it is stale).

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

// How far a pile reaches down over its panel's top edge, and out past its sides, px.
const OVERLAP = 7
const OVERHANG = 3
/** Snow lower than this is not drawn. */
const BARE = 0.8

export type Corners = { left: number; right: number }

/** How far a panel's top edge has dropped at x px from its left, along its rounded corners. */
export function cornerDrop(x: number, width: number, corners: Corners): number {
  const left = x < width / 2
  const r = left ? corners.left : corners.right
  // Not the last 2 px, where the edge is all but upright: snow ends on the corner, not down the panel's side.
  const d = r - Math.max(2, left ? x : width - x)
  return d <= 0 ? 0 : r - Math.sqrt(r * r - d * d)
}

/** How far a pile's underside hangs over the panel's edge at x px. */
export type Hang = (x: number) => number

/** A random underside: waves of uneven lengths, so no two piles match and none repeats itself. Always deep enough to
 *  cover the border. */
export function pileHang(rand: Rand): Hang {
  const waves = [
    { a: 0.8, from: 40, to: 75 },
    { a: 1.2, from: 90, to: 170 },
    { a: 1, from: 210, to: 380 }
  ].map((w) => ({ a: w.a, k: (Math.PI * 2) / (w.from + rand() * (w.to - w.from)), p: rand() * Math.PI * 2 }))
  return (x) => waves.reduce((sum, w) => sum + w.a * Math.sin(x * w.k + w.p), OVERLAP + 0.8)
}

export type Point = { x: number; y: number }

/** The drawn pieces of a pile, from the panel's top left corner (y down): each one's surface and underside, left to
 *  right. The underside lies inside the panel, corners included, so no gap shows between the snow and the border. */
export function pileShapes(h: number[], width: number, corners: Corners, hang: Hang): { top: Point[]; under: Point[] }[] {
  const shapes: { top: Point[]; under: Point[] }[] = []
  const last = h.length - 1
  const col = width / last
  // Px by px near the ends, where the edge bends most.
  const fine = Math.max(12, corners.left, corners.right)
  // The underside sags over a rounded corner in one soft swell, wider than the corner itself, and turns up into a round
  // nose at the very end.
  const droop = (x: number): number => {
    const left = x < width / 2
    const reach = 2 * (left ? corners.left : corners.right)
    const edge = left ? x : width - x
    return edge >= reach ? 0 : (cornerDrop(left ? 0 : width, width, corners) * (1 + Math.cos((Math.PI * edge) / reach))) / 2
  }
  const nose = (edge: number): number => (edge >= 6 ? 0 : 5 * (1 - Math.sqrt(1 - Math.pow(1 - edge / 6, 2))))
  let i = 0
  while (i <= last) {
    while (i <= last && h[i] < BARE) i++
    if (i > last) break
    // One bare column more on each side, so a piece thins out instead of ending in a wall.
    const from = Math.max(0, i - 1) * col
    while (i <= last && h[i] >= BARE) i++
    const to = Math.min(last, i) * col
    const top: Point[] = []
    const under: Point[] = []
    for (let x = from; ;) {
      const edge = Math.min(x, width - x)
      // The ends hold no snow of their own; they are as thick as what lies just inside them, rounded off.
      const near = edge < col ? h[x < width / 2 ? 1 : last - 1] : heightAt(h, x / col)
      const tall = edge < col ? near * Math.sqrt(edge / col) : near
      const ground = cornerDrop(x, width, corners)
      const out = OVERHANG * Math.pow(Math.max(0, 1 - edge / 12), 2) * Math.min(1, near / 4)
      const px = x < width / 2 ? x - out : x + out
      top.push({ x: px, y: ground - tall })
      const deep = Math.min(1, near / 3)
      under.push({ x: px, y: Math.max(ground, deep * (hang(x) + droop(x) - nose(edge))) })
      if (x >= to) break
      x = Math.min(to, x + (edge < 3 ? 0.25 : edge < fine ? 1 : PILE_COL))
    }
    shapes.push({ top, under })
  }
  return shapes
}

// ---- piles on panels ----

/** Panels snow piles on: a selector and the tallest pile, in px. */
export type PileSpec = { selector: string; maxH: number }

export type Pile = { cap: number[]; h: number[]; hang: Hang; place: string; seen: number; owner: WeakRef<Element> }
type Shown = {
  el: Element
  pile: Pile
  left: number
  top: number
  width: number
  corners: Corners
  clip: DOMRect | null
  visible: boolean
}
type Bit = { x: number; y: number; vx: number; vy: number; r: number; life: number; age: number }

const BRUSH = 26
// The most a passing pointer throws the bits, px per move: a quick one would shoot them off the page.
const MAX_THROW = 30

/** Every pile kept, and the one each panel has now. */
export type Piles = { all: Pile[]; of: WeakMap<Element, Pile> }

const piles: Piles = { all: [], of: new WeakMap() }

/** The panel's own pile. One drawn again at the same place (the composer on another chat) takes over the snow its old
 *  element left; panels on the page together never share, even in a column where left and width are the same. */
export function pileOf(held: Piles, el: Element, place: string, cap: () => number[]): Pile {
  const own = held.of.get(el)
  if (own?.place === place) return own
  let pile = held.all.find((p) => {
    if (p.place !== place) return false
    const owner = p.owner.deref()
    return !owner?.isConnected || held.of.get(owner) !== p
  })
  if (!pile) {
    const most = cap()
    pile = { cap: most, h: most.map(() => 0), hang: pileHang(Math.random), place, seen: 0, owner: new WeakRef(el) }
    held.all.push(pile)
  }
  pile.owner = new WeakRef(el)
  held.of.set(el, pile)
  return pile
}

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

/** Snow piling up on the panels matched by specs, over the page, and brushed off by the pointer passing over them. */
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
        const style = getComputedStyle(el)
        const radius = (v: string) => Math.min(parseFloat(v) || 0, r.width / 2, r.height / 2)
        const place = `${spec.selector}:${Math.round(r.left)}:${Math.round(r.width)}`
        const pile = pileOf(piles, el, place, () => pileCap(r.width, maxH, Math.random))
        pile.seen = now
        next.push({
          el,
          pile,
          left: r.left,
          top: r.top,
          width: r.width,
          corners: { left: radius(style.borderTopLeftRadius), right: radius(style.borderTopRightRadius) },
          clip: scrollClip(el),
          visible: !covered(el, r.left, r.top, r.width, maxH)
        })
      }
    }
    shown = next
    // Places no longer drawn (a resize moves every panel) are dropped once there are many.
    if (piles.all.length > 40) piles.all = piles.all.sort((a, b) => b.seen - a.seen).slice(0, 40)
  }

  let bits: Bit[] = []
  // Where the pointer was; null when it was not over the page (or, for a finger, not down).
  let from: Point | null = null
  const sweep = (a: Point, b: Point) => {
    const vx = b.x - a.x
    const vy = b.y - a.y
    const throwX = Math.max(-MAX_THROW, Math.min(MAX_THROW, vx))
    const throwY = Math.max(-MAX_THROW, Math.min(0, vy))
    // Along the stroke, not just its ends, so a quick move leaves no islands.
    const steps = Math.max(1, Math.ceil(Math.hypot(vx, vy) / 6))
    for (let k = 1; k <= steps; k++) {
      const px = a.x + (vx * k) / steps
      const py = a.y + (vy * k) / steps
      for (const s of shown) {
        // Only the panel the pointer is on, not one beside it within the brush's reach.
        if (!s.visible || px < s.left - OVERHANG || px > s.left + s.width + OVERHANG) continue
        if (s.clip && (py < s.clip.top || py > s.clip.bottom)) continue
        // Only snow the pointer touches: moving about inside the panel leaves its pile alone.
        const ground = s.top + cornerDrop(px - s.left, s.width, s.corners)
        if (py > ground + OVERLAP) continue
        const col = s.width / (s.pile.h.length - 1)
        const removed = brushOff(s.pile.h, (px - s.left) / col, BRUSH / col, ground - py - BRUSH * 0.5)
        removed.forEach((amount, i) => {
          if (amount < 0.5 || bits.length > 900) return
          const n = Math.min(4, Math.ceil(amount / 6))
          for (let c = 0; c < n; c++) {
            bits.push({
              x: s.left + i * col + (Math.random() - 0.5) * col,
              y: s.top - s.pile.h[i] - Math.random() * amount,
              vx: throwX * 18 + (Math.random() - 0.5) * 140,
              vy: throwY * 12 - 60 - Math.random() * 160,
              r: 0.8 + Math.random() * 2.2,
              life: 0.7 + Math.random() * 0.8,
              age: 0
            })
          }
        })
      }
    }
  }
  const onMove = (e: PointerEvent) => {
    const to = { x: e.clientX, y: e.clientY }
    sweep(from ?? to, to)
    from = to
  }
  // The next move starts a new stroke, not one across the page from here.
  const onGone = () => {
    from = null
  }
  const onUp = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') onGone()
  }
  const root = document.documentElement
  window.addEventListener('pointermove', onMove, { capture: true, passive: true })
  window.addEventListener('pointerup', onUp, true)
  window.addEventListener('pointercancel', onGone, true)
  root.addEventListener('pointerleave', onGone)

  const drawPile = (s: Shown, light: boolean) => {
    // A smooth line through points, bending at each and passing midway between them.
    const curve = (points: Point[]) => {
      for (let i = 0; i < points.length - 1; i++) {
        const p = points[i]
        const q = points[i + 1]
        ctx.quadraticCurveTo(s.left + p.x, s.top + p.y, s.left + (p.x + q.x) / 2, s.top + (p.y + q.y) / 2)
      }
    }
    for (const { top, under } of pileShapes(s.pile.h, s.width, s.corners, s.pile.hang)) {
      const back = [...under].reverse()
      // Around and back to the start, so both ends are rounded too.
      const ring = [...top, ...back, top[0]]
      ctx.beginPath()
      ctx.moveTo(s.left + (back[back.length - 1].x + top[0].x) / 2, s.top + (back[back.length - 1].y + top[0].y) / 2)
      curve(ring)
      ctx.closePath()
      const tall = Math.max(1, ...top.map((p) => -p.y))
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
    for (const s of shown) grow(s.pile.h, s.pile.cap, dt, Math.random)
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
    window.removeEventListener('pointermove', onMove, true)
    window.removeEventListener('pointerup', onUp, true)
    window.removeEventListener('pointercancel', onGone, true)
    root.removeEventListener('pointerleave', onGone)
    canvas.remove()
  }
}

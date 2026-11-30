import { PICK_HOVER_MS, type PickRect } from '@zumibot/shared/picks'

/**
 * Where a page box lands on the letterboxed picture: the inverse of `browserPoint`, same math, in the surface's own
 * coordinates plus its origin. Clipped to the page; null when nothing of it shows.
 */
export function pickRect(
  rect: PickRect,
  surface: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  width: number,
  height: number
): { left: number; top: number; width: number; height: number } | null {
  const scale = Math.min(surface.width / width, surface.height / height)
  if (!Number.isFinite(scale) || scale <= 0) return null
  const x0 = Math.max(0, rect.x),
    y0 = Math.max(0, rect.y),
    x1 = Math.min(width, rect.x + rect.width),
    y1 = Math.min(height, rect.y + rect.height)
  if (!(x1 > x0) || !(y1 > y0)) return null
  return {
    left: surface.left + (surface.width - width * scale) / 2 + x0 * scale,
    top: surface.top + (surface.height - height * scale) / 2 + y0 * scale,
    width: (x1 - x0) * scale,
    height: (y1 - y0) * scale
  }
}

/**
 * Hover moves arrive at pointer speed; the server drops a hover that finds it busy. At most one call in flight, the
 * latest point wins, and at most one send per `ms` (the first waits a tick, so moves in one burst send once).
 */
export function createHoverThrottle(send: (x: number, y: number) => Promise<unknown>, ms = PICK_HOVER_MS, now: () => number = Date.now) {
  let latest: { x: number; y: number } | null = null,
    timer: ReturnType<typeof setTimeout> | undefined,
    inFlight = false,
    lastSent = -Infinity,
    generation = 0
  const schedule = (): void => {
    if (timer !== undefined || inFlight || !latest) return
    timer = setTimeout(fire, Math.max(0, lastSent + ms - now()))
  }
  const fire = (): void => {
    timer = undefined
    const point = latest
    latest = null
    if (!point) return
    inFlight = true
    lastSent = now()
    const mine = generation
    const done = (): void => {
      // A cancel while this call was out already reset the state; a stale call must not touch a newer one's.
      if (mine !== generation) return
      inFlight = false
      schedule()
    }
    // A failed hover is dropped: the next move asks again.
    void send(point.x, point.y).then(done, done)
  }
  return {
    move(x: number, y: number): void {
      latest = { x, y }
      schedule()
    },
    cancel(): void {
      generation++
      latest = null
      inFlight = false
      clearTimeout(timer)
      timer = undefined
    }
  }
}

/** A server may drop a request with no reply (its epoch moved); the panel must never wait on one forever. */
export function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      }
    )
  })
}

import type { ScreenPickerSource } from '@zumibot/shared/desktop'
import { isSameOrigin } from './navigation'

export type SourceKind = 'window' | 'monitor' | 'unknown'

export interface RawSource {
  id: string
  name: string
  thumbnail: string
}

export type PickerSource = ScreenPickerSource

/** What the shell's own windows are called to the window manager: a window source with either is not offered. */
export interface OwnWindows {
  titles?: readonly string[]
  ids?: readonly string[]
}

/**
 * Screen sharing is only for the connected server's own app or island page: same origin, main frame, no audio. A
 * subframe could be an embedded page, and audio is never asked for (look only).
 */
export function isDisplayCaptureAllowed(frameUrl: string, isMainFrame: boolean, origin: string, wantsAudio: boolean): boolean {
  return origin !== '' && isMainFrame && !wantsAudio && isSameOrigin(frameUrl, origin)
}

/** A Wayland session shows the desktop's own portal dialog while sources are listed, so the shell adds no picker. */
export function isWaylandPortal(env: NodeJS.ProcessEnv): boolean {
  return env['XDG_SESSION_TYPE'] === 'wayland'
}

/** Electron names a source `screen:N:0` or `window:ID:0`. */
export function sourceKind(id: string): SourceKind {
  if (id.startsWith('screen:')) return 'monitor'
  if (id.startsWith('window:')) return 'window'
  return 'unknown'
}

/** Screens first, then windows, each in the order the capturer gave; anything else and ZumiBot's own windows are dropped. */
export function pickerSources(raw: readonly RawSource[], own: OwnWindows = {}): PickerSource[] {
  const titles = new Set(own.titles ?? [])
  const ids = new Set(own.ids ?? [])
  const out: PickerSource[] = []
  for (const s of raw) {
    const kind = sourceKind(s.id)
    if (kind === 'unknown') continue
    if (kind === 'window' && (titles.has(s.name) || ids.has(s.id))) continue
    out.push({ id: s.id, name: s.name, kind, thumbnail: s.thumbnail })
  }
  return [...out.filter((s) => s.kind === 'monitor'), ...out.filter((s) => s.kind === 'window')]
}

/** The frame is Electron's `WebFrameMain` in the shell; only its url and parent are read here. */
export interface FrameLike {
  url: string
  parent: unknown
}

export interface DisplayRequestLike<F extends FrameLike = FrameLike> {
  frame: F | null
  videoRequested: boolean
  audioRequested: boolean
}

export interface DisplayMediaDeps<W extends object, F extends FrameLike = FrameLike> {
  /** The server origin of the window whose page asked (each server view and popout has its own), '' for none. */
  origin(w: W | null): string
  /** The window whose page asked, or null for one that is not ours to answer. */
  windowOf(frame: F): W | null
  getSources(): Promise<RawSource[]>
  own(): OwnWindows
  wayland: boolean
  /** Shows the picker for that window; resolves the chosen id, or null for Cancel or close. */
  pick(w: W, sources: PickerSource[]): Promise<string | null>
  /** Milliseconds clock; tests set it. */
  now?(): number
}

/** How long a granted pick waits for the display-media handler to take it; one nobody takes is dropped. */
export const PENDING_PICK_MS = 5000

/** What Electron's permission request handler is told about a `display-capture` ask. */
export interface PermissionAsk {
  requestingUrl: string
  isMainFrame: boolean
  mediaTypes?: readonly string[]
}

type Source = { id: string; name: string }
type Answer = { video?: Source }
type Pending = { source: Source; kind: SourceKind; until: number }

/**
 * Consent sits at the permission layer, because that is where every capture path passes. For `getDisplayMedia` Electron
 * raises the `display-capture` request first and only then the display-media handler; the legacy `getUserMedia` with
 * `chromeMediaSource` raises the same request and, once granted, captures a source id the page chose with no picker and
 * never reaches the display-media handler. So `permission` grants only after the user picked a source in the shell's picker,
 * and `handle` then hands that very source to the page. With no pick waiting (another Electron order) `handle` shows the
 * picker itself, which is safe since a legacy call never reaches it.
 */
export function createDisplayMedia<W extends object, F extends FrameLike = FrameLike>(d: DisplayMediaDeps<W, F>) {
  // The kind of the last source granted to each window's page, so the page can tell a window from a whole screen.
  const kinds = new WeakMap<W, SourceKind>()
  // A pick the permission request granted and the display-media handler has not taken yet, per asking window.
  const pending = new WeakMap<W, Pending>()
  const now = d.now ?? Date.now
  let busy = false

  async function choose(w: W): Promise<Source | null> {
    const raw = await d.getSources()
    if (d.wayland) {
      const only = raw[0]
      return only ? { id: only.id, name: only.name } : null
    }
    const list = pickerSources(raw, d.own())
    if (list.length === 0) return null
    const id = await d.pick(w, list)
    const picked = list.find((s) => s.id === id)
    return picked ? { id: picked.id, name: picked.name } : null
  }

  /** Runs the one picker; false when another is open. `done` gets the pick or null, with `busy` already freed (the page may ask again at once). */
  function pickFor(w: W, done: (picked: Source | null) => void): boolean {
    if (busy) return false
    busy = true
    choose(w).then(
      (picked) => {
        busy = false
        done(picked)
      },
      () => {
        busy = false
        done(null)
      }
    )
    return true
  }

  return {
    /** The permission request handler's answer for `display-capture`: opens the picker and grants only after a pick. */
    permission(w: W | null, ask: PermissionAsk, callback: (granted: boolean) => void): void {
      let done = false
      const answer = (granted: boolean): void => {
        if (done) return
        done = true
        callback(granted)
      }
      // Fail closed: an ask that does not say it is video-only (no mediaTypes, empty, or anything but 'video') is refused.
      const videoOnly = !!ask.mediaTypes && ask.mediaTypes.length > 0 && ask.mediaTypes.every((t) => t === 'video')
      if (!w || !videoOnly || !isDisplayCaptureAllowed(ask.requestingUrl, ask.isMainFrame, d.origin(w), false)) {
        answer(false)
        return
      }
      const started = pickFor(w, (picked) => {
        if (!picked) {
          answer(false)
          return
        }
        pending.set(w, { source: picked, kind: sourceKind(picked.id), until: now() + PENDING_PICK_MS })
        answer(true)
      })
      if (!started) answer(false)
    },
    handle(req: DisplayRequestLike<F>, callback: (streams: Answer) => void): void {
      let done = false
      const answer = (a: Answer): void => {
        if (done) return
        done = true
        callback(a)
      }
      let w: W | null = null
      try {
        w = req.frame ? d.windowOf(req.frame) : null
      } catch {
        w = null
      }
      // Taken whatever happens next: a pick serves one request, never a later one.
      const mine = w ? pending.get(w) : undefined
      if (w) pending.delete(w)
      // A disposed frame throws on url/parent; the callback must still be called.
      let allowed = false
      try {
        allowed =
          !!req.frame &&
          !!w &&
          req.videoRequested &&
          isDisplayCaptureAllowed(req.frame.url, req.frame.parent === null, d.origin(w), req.audioRequested)
      } catch {
        allowed = false
      }
      if (!allowed || !w) {
        answer({})
        return
      }
      if (mine && mine.until > now()) {
        kinds.set(w, mine.kind)
        answer({ video: mine.source })
        return
      }
      // One picker at a time: a second ask while one is open is refused, never queued.
      const started = pickFor(w, (picked) => {
        if (picked) kinds.set(w, sourceKind(picked.id))
        answer(picked ? { video: picked } : {})
      })
      if (!started) answer({})
    },
    kindFor(w: W): SourceKind {
      return kinds.get(w) ?? 'unknown'
    }
  }
}

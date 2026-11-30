import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import {
  fitBrowserViewport,
  sameBrowserViewport,
  type BrowserCommand,
  type BrowserFrame,
  type BrowserInput,
  type BrowserStatus,
  type BrowserTarget,
  type BrowserViewport
} from '@zumibot/shared/browser'
import type { PickChip, PickHover } from '@zumibot/shared/picks'
import type { ZumiBotApi } from '@zumibot/shared/types'
import { createBrowserClient, type BrowserClient } from './net/browser'
import { redirectToLogin } from './net/signedOut'
import { initialRecording, reduceRecording, type RecordingEvent, type ReplaceMode } from './state/browserRecording'
import type { BrowserAction } from '@zumibot/shared/browserRecording'
import { createBrowserFrames, initialBrowserView, reduceBrowserView, safeReopenOrigin, type BrowserViewEvent } from './state/browserView'
import { withTimeout } from './state/browserPick'
import { errorMessage } from './errors'

export type BrowserInteraction = BrowserInput extends infer I ? (I extends BrowserInput ? Omit<I, 'generation' | 'tabId'> : never) : never
export type AgentBrowser = ReturnType<typeof useAgentBrowser>
export const AgentBrowserContext = createContext<AgentBrowser | null>(null)
export const useBrowser = (): AgentBrowser | null => useContext(AgentBrowserContext)
const shortcutKey = (profileId: string): string => `zumibot.browser.origin:${location.origin}:${profileId}`
const loadOrigin = (profileId: string): string | null => {
  try {
    return safeReopenOrigin(localStorage.getItem(shortcutKey(profileId)) ?? '')
  } catch {
    return null
  }
}

// A hover is cheap and repeats; a pick may wait behind an agent's command on the server. Neither may hang the panel if the
// server drops the request without a reply.
const HOVER_REPLY_MS = 3000
const PICK_REPLY_MS = 30_000
export interface AgentBrowserOptions {
  /** A picked element's chip, for the composer. */
  onPicked?(chatId: string, chip: PickChip): void
  /** Only `picks.replace` is used: Pick again moves a new pick onto a sent one. */
  api?: Pick<ZumiBotApi, 'picks'>
  /** "Make workflow step": opens a Zumi Bot chat with this text in its composer; absent where the app cannot (the island). */
  makeWorkflow?(text: string, done: () => void): void
}

/** Owns the only viewer/client. Mounting the hook never connects or subscribes. */
export function useAgentBrowser(scope: string, o: AgentBrowserOptions = {}) {
  const [state, setState] = useState(initialBrowserView)
  const stateRef = useRef(state)
  const client = useRef<BrowserClient | null>(null)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const image = useRef<{ bitmap: ImageBitmap; frame: BrowserFrame } | null>(null)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  const [reopenOrigin, setReopenOrigin] = useState<string | null>(null)
  const resume = useRef(false)
  const subscription = useRef(0)
  // The panel's surface, and what this watch last told the server (a new watch is a new server viewer).
  const surface = useRef<BrowserViewport | null>(null)
  const sized = useRef<{ watch: number; viewport: BrowserViewport } | null>(null)
  const mounted = useRef(true)
  // The sent pick a Pick again click replaces, and whether the last pick failed (its error line clears on the next try).
  const repick = useRef<string | undefined>(undefined)
  const pickFailed = useRef(false)
  const picked = useRef(o)
  picked.current = o
  const dispatch = (event: BrowserViewEvent): void => {
    const next = reduceBrowserView(stateRef.current, event)
    stateRef.current = next
    if (mounted.current) setState(next)
  }
  // Teach by demo: the live recording and the review of the one just stored.
  const [recording, setRecording] = useState(initialRecording)
  const recordingRef = useRef(recording)
  const recDispatch = (event: RecordingEvent): void => {
    const next = reduceRecording(recordingRef.current, event)
    if (next === recordingRef.current) return
    recordingRef.current = next
    if (mounted.current) setRecording(next)
  }
  // Record again: the review's Make button replaces the steps of this workflow step instead of asking Zumi Bot. `apply` is the
  // editor's own edit of its draft (false when the step is gone); it lives in a ref, never in state.
  const [replace, setReplace] = useState<ReplaceMode | null>(null)
  const replaceRef = useRef<{ mode: ReplaceMode; apply: (actions: BrowserAction[]) => boolean } | null>(null)
  const setReplaceMode = (next: { mode: ReplaceMode; apply: (actions: BrowserAction[]) => boolean } | null): void => {
    replaceRef.current = next
    if (mounted.current) setReplace(next?.mode ?? null)
  }
  const paint = (): void => {
    const el = canvas.current,
      current = image.current
    if (!el) return
    if (!current) {
      el.getContext('2d')?.clearRect(0, 0, el.width, el.height)
      return
    }
    // Device pixels: a HiDPI frame is larger than its CSS size, and is shown 1:1 when it fits the surface.
    el.width = current.bitmap.width
    el.height = current.bitmap.height
    el.getContext('2d')?.drawImage(current.bitmap, 0, 0)
  }
  const frames = useRef<ReturnType<typeof createBrowserFrames<ImageBitmap>> | null>(null)
  if (!frames.current)
    frames.current = createBrowserFrames<ImageBitmap>({
      decode: (f) => createImageBitmap(new Blob([new Uint8Array(f.jpeg)], { type: 'image/jpeg' })),
      show: (bitmap, frame) => {
        image.current = bitmap && frame ? { bitmap, frame } : null
        paint()
        if (mounted.current) setSize(frame && bitmap ? { width: frame.width, height: frame.height } : null)
      }
    })
  const sendViewport = (): void => {
    const s = stateRef.current,
      wanted = surface.current,
      watch = subscription.current
    if (!wanted || !s.open || !s.visible || s.status?.state !== 'ready') return
    if (sized.current?.watch === watch && sameBrowserViewport(sized.current.viewport, wanted)) return
    sized.current = { watch, viewport: wanted }
    // A failure is retried by the next ready status or resize.
    void client.current?.viewport(wanted).catch(() => {
      if (sized.current?.watch === watch) sized.current = null
    })
  }
  const showStatus = (status: BrowserStatus | null): void => {
    const before = stateRef.current
    // Before anything else: control gone ends a recording whether or not the server's `off` ever arrives.
    recDispatch({ type: 'status', status })
    frames.current!.page(status)
    if (!status) {
      dispatch({ type: 'disconnect' })
      return
    }
    const changed = before.status && before.status.generation !== status.generation
    dispatch({ type: 'status', status })
    sendViewport()
    // A replaced page must release server ownership too; local revocation is immediate.
    if (changed && (before.control || before.controlPending) && status.state === 'ready')
      void client.current?.takeControl(false).catch(() => {})
    const tab = status.tabs.find((t) => t.id === status.activeTabId)
    const origin = tab ? safeReopenOrigin(tab.url) : null
    try {
      if (origin) localStorage.setItem(shortcutKey(status.profileId), origin)
    } catch {
      /* Storage is optional. */
    }
    setReopenOrigin(origin ?? loadOrigin(status.profileId))
  }
  const subscribe = (target: BrowserTarget): void => {
    const request = ++subscription.current
    void client.current!.watch(target).catch((error) => {
      if (request === subscription.current && stateRef.current.open && stateRef.current.visible)
        dispatch({ type: 'error', error: errorMessage(error) })
    })
  }
  useEffect(() => {
    mounted.current = true
    const c = createBrowserClient({
      url: `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws/browser`,
      onStatus: showStatus,
      onFrame: (frame) => frames.current!.push(frame),
      onRecording: (message) => recDispatch({ type: 'message', message }),
      onSignedOut: () => redirectToLogin(),
      onConnection: (connected) => {
        if (!connected) {
          resume.current = stateRef.current.open && stateRef.current.visible
          if (resume.current) dispatch({ type: 'error', error: 'Browser connection lost. Reconnecting…' })
        } else if (resume.current) {
          resume.current = false
          const s = stateRef.current
          if (s.open && s.visible && s.target) subscribe(s.target)
        }
      }
    })
    client.current = c
    const visible = (): void => {
      const show = document.visibilityState !== 'hidden'
      if (show === stateRef.current.visible) return
      dispatch({ type: 'visible', visible: show })
      if (!show) {
        resume.current = false
        c.unwatch()
        frames.current!.clear()
      } else if (stateRef.current.open && stateRef.current.target) subscribe(stateRef.current.target)
    }
    visible()
    document.addEventListener('visibilitychange', visible)
    return () => {
      mounted.current = false
      document.removeEventListener('visibilitychange', visible)
      c.close()
      frames.current!.clear()
      client.current = null
    }
  }, [])
  const close = (): void => {
    subscription.current++
    resume.current = false
    recDispatch({ type: 'reset' })
    setReplaceMode(null)
    dispatch({ type: 'close' })
    client.current?.unwatch()
    frames.current!.clear()
    setReopenOrigin(null)
  }
  useEffect(() => {
    close()
  }, [scope])
  const openTarget = (target: BrowserTarget): void => {
    resume.current = false
    // Another agent's browser is no longer the one Record again asked for.
    if (replaceRef.current && replaceRef.current.mode.agent !== target.agent) setReplaceMode(null)
    recDispatch({ type: 'reset' })
    frames.current!.clear()
    dispatch({ type: 'open', target })
    setReopenOrigin(null)
    if (stateRef.current.visible) subscribe(target)
  }
  const failedInteraction = (error: unknown, epoch: number): void => {
    if (stateRef.current.epoch !== epoch) return
    dispatch({ type: 'error', error: errorMessage(error) })
    void client.current?.takeControl(false).catch(() => {})
  }
  return {
    state,
    recording,
    /** Set while the review is for Record again: Make then replaces the steps of that workflow step. */
    replace,
    /** "Make workflow step": opens a Zumi Bot chat with this text in its composer, unsent; `done` runs once navigation goes through. Null where the app cannot (the island). */
    makeWorkflow: o.makeWorkflow ?? null,
    size,
    reopenOrigin,
    canvasRef: useCallback((element: HTMLCanvasElement | null) => {
      canvas.current = element
      paint()
    }, []),
    /**
     * Record again: opens the agent's browser (as it is, when already open for it) with the review's Make button set to replace the
     * steps of `mode`'s workflow step through `apply`.
     */
    openReplace(target: BrowserTarget, mode: ReplaceMode, apply: (actions: BrowserAction[]) => boolean) {
      const s = stateRef.current
      if (!(s.open && s.target && s.target.agent === target.agent && s.target.requestId === undefined)) openTarget(target)
      setReplaceMode({ mode, apply })
    },
    /** The editor that asked for Record again is leaving: Make goes back to Zumi Bot. Another editor's request stays. */
    cancelReplace(apply: (actions: BrowserAction[]) => boolean) {
      if (replaceRef.current?.apply === apply) setReplaceMode(null)
    },
    /** Writes the review's steps into the draft step; false when there is nothing to write them into. Ends Record again. */
    applyReplace(steps: BrowserAction[]): boolean {
      const current = replaceRef.current
      if (!current) return false
      const done = current.apply(steps)
      if (done) setReplaceMode(null)
      return done
    },
    open: openTarget,
    close,
    expand(expanded: boolean) {
      dispatch({ type: 'expanded', expanded })
    },
    /** The surface's CSS size and the screen's pixel density; the page is resized to fit it. */
    resize(width: number, height: number, density: number) {
      surface.current = fitBrowserViewport(width, height, density)
      sendViewport()
    },
    retry() {
      const s = stateRef.current
      if (s.target && s.open && s.visible) {
        dispatch({ type: 'release' })
        subscribe(s.target)
      }
    },
    async takeControl(on: boolean) {
      if (!on) {
        dispatch({ type: 'release' })
        const epoch = stateRef.current.epoch
        try {
          await client.current?.takeControl(false)
        } catch (error) {
          failedInteraction(error, epoch)
        }
        return
      }
      dispatch({ type: 'controlPending' })
      const epoch = stateRef.current.epoch
      try {
        await client.current?.takeControl(true)
        dispatch({ type: 'controlAck', epoch })
      } catch (error) {
        if (epoch === stateRef.current.epoch) dispatch({ type: 'error', error: errorMessage(error) })
      }
    },
    /** Starting takes control when nobody holds it (as Take control does); stopping keeps control and opens the review on `saved`. */
    async record(on: boolean) {
      if (!on) {
        try {
          await client.current?.record(false)
        } catch (error) {
          dispatch({ type: 'error', error: errorMessage(error) })
        }
        return
      }
      const had = stateRef.current.control
      recDispatch({ type: 'pending' })
      if (!had) dispatch({ type: 'controlPending' })
      const epoch = stateRef.current.epoch
      try {
        await client.current?.record(true)
        if (!had) dispatch({ type: 'controlAck', epoch })
      } catch (error) {
        recDispatch({ type: 'failed' })
        if (epoch === stateRef.current.epoch) dispatch({ type: 'error', error: errorMessage(error) })
      }
    },
    /** Arms the one-shot Grab tool; the recording's next message says whether it is still armed. */
    async grab(on: boolean) {
      await client.current?.grab(on)
    },
    editReview(steps: BrowserAction[]) {
      recDispatch({ type: 'edit', steps })
    },
    closeReview() {
      recDispatch({ type: 'closeReview' })
    },
    /** Recent recordings: reopens a stored recording's review (one whose `saved` never reached this panel). */
    openReview(id: string, steps: BrowserAction[]) {
      recDispatch({ type: 'open', id, steps })
    },
    input(input: BrowserInteraction) {
      const s = stateRef.current
      if (!s.control || !s.visible || !s.open || !s.status?.activeTabId) return
      void client.current
        ?.input({ ...input, generation: s.status.generation, tabId: s.status.activeTabId } as BrowserInput)
        .catch((error) => failedInteraction(error, s.epoch))
    },
    async uploadFiles(files: File[]) {
      const s = stateRef.current,
        status = s.status
      if (!s.control || !s.open || !s.visible || status?.control !== 'you' || !status.uploadToken || !status.activeTabId)
        throw new Error('Take control to upload files')
      if (files.length > 10 || files.some((f) => f.size > 25 * 1024 * 1024)) throw new Error('Choose up to 10 files, at most 25 MB each')
      const current = () => {
        const now = stateRef.current
        return (
          now.epoch === s.epoch &&
          now.control &&
          now.status?.generation === status.generation &&
          now.status.activeTabId === status.activeTabId
        )
      }
      const ids: string[] = []
      for (const file of files) {
        if (!current()) throw new Error('Browser page changed; choose files again')
        const response = await fetch('/api/browser/files/stage', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'X-File-Name': encodeURIComponent(file.name),
            'X-Browser-Upload': status.uploadToken,
            'X-Browser-Generation': status.generation,
            'X-Browser-Tab': status.activeTabId
          },
          body: file
        })
        if (!response.ok) throw new Error('Browser upload denied or file limit reached')
        const staged = (await response.json()) as { id: string }
        if (typeof staged.id !== 'string' || !/^[A-Za-z0-9-]{1,128}$/.test(staged.id)) throw new Error('Browser upload failed')
        ids.push(staged.id)
      }
      if (!current()) throw new Error('Browser page changed; choose files again')
      await client.current!.navigate({ op: 'chooseFiles', fileIds: ids })
    },
    navigate(command: BrowserCommand) {
      const s = stateRef.current
      if (!s.control) return
      void client.current?.navigate(command).catch((error) => failedInteraction(error, s.epoch))
    },
    async answer(target: BrowserTarget, decision: 'done' | 'cancel') {
      if (!target.requestId) throw new Error('Browser request is unavailable')
      if (stateRef.current.target?.agent === target.agent) dispatch({ type: 'release' })
      await client.current!.answer(target.requestId, decision, target)
      if (stateRef.current.target?.requestId === target.requestId) close()
    },
    /** `repickFor` is a sent pick's id: the next pick replaces it instead of becoming a new chip, then pick mode ends. */
    pickMode(on: boolean, repickFor?: string) {
      const before = stateRef.current
      repick.current = on ? repickFor : undefined
      if (on && !before.pick && (before.control || before.controlPending)) void client.current?.takeControl(false).catch(() => {})
      dispatch({ type: 'pick', on })
      // A refused turn-on (no ready page) must not leave a repick waiting for a later one.
      if (!stateRef.current.pick) repick.current = undefined
    },
    /** A hover answers its element's box and label, silently null on any failure; a pick answers the chip or shows its error. */
    async pick(x: number, y: number, hover: boolean): Promise<PickHover | PickChip | null> {
      const s = stateRef.current,
        chatId = s.target?.chatId,
        c = client.current
      if (!c || !chatId || !s.pick || !s.open || !s.visible || s.status?.state !== 'ready') return null
      const page = `${s.status.generation}:${s.status.activeTabId}`
      const same = (): boolean => {
        const now = stateRef.current
        return (
          now.open &&
          now.target?.chatId === chatId &&
          now.status?.state === 'ready' &&
          `${now.status.generation}:${now.status.activeTabId}` === page
        )
      }
      if (!hover && pickFailed.current) {
        pickFailed.current = false
        dispatch({ type: 'pick', on: true })
      }
      // Taken now, not when the reply lands: turning pick mode off meanwhile must not turn a replacement into a new chip.
      const again = hover ? undefined : repick.current
      try {
        const result = await withTimeout(
          c.pick({ x, y }, hover),
          hover ? HOVER_REPLY_MS : PICK_REPLY_MS,
          hover ? 'Pick timed out' : 'The pick took too long. Try again.'
        )
        if (!result?.ok) return null
        // A hover that moved to another page answers for the old one; a pick the user made still counts.
        if (hover) return same() && stateRef.current.pick ? (result.data as PickHover) : null
        if (!stateRef.current.open || stateRef.current.target?.chatId !== chatId) return null
        const chip = result.data as PickChip
        if (again) {
          repick.current = undefined
          dispatch({ type: 'pick', on: false })
          await picked.current.api?.picks.replace(chatId, again, chip.id)
        } else picked.current.onPicked?.(chatId, chip)
        return chip
      } catch (error) {
        // A hover that fails (busy, nothing there, a dialog) is silent: the next move asks again.
        if (hover) return null
        pickFailed.current = true
        if (stateRef.current.open) dispatch({ type: 'error', error: errorMessage(error) })
        return null
      }
    },
    forget(agent: string) {
      const s = stateRef.current
      if (s.target?.agent === agent) {
        if (s.status)
          try {
            localStorage.removeItem(shortcutKey(s.status.profileId))
          } catch {
            /* Storage is optional. */
          }
        close()
      }
    }
  }
}

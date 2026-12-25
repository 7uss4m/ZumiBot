import { useCallback, useEffect, useRef, useState } from 'react'
import { PANEL_PAGE, panelMessage, type ShellMessage } from '@zumibot/shared/webPanel'
import { parseWebPickCode } from '@zumibot/shared/webPick'
import { WebPickCallError, openPanel, pairWith, unpair, type WebPickServer } from '../net/webPick'
import { armFor, browserName, serverPattern, type DraftPick, type PagePick } from '../state/webPick'
import { shoot } from './capture'

const CLICK_ICON = "Click the ZumiBot button in Chrome's toolbar to pick on this tab."
const CLOSED_PAGE = 'Chrome lets no extension look at this page.'
const errorText = (e: unknown): string => (e instanceof WebPickCallError ? e.message : 'Something went wrong. Try again.')

/** Runs the picker in the page and waits for the click. Null when it was cancelled or the page went away. */
async function pickIn(tabId: number): Promise<PagePick | null> {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['pick.js'] })
  const port = chrome.tabs.connect(tabId, { name: 'pick' })
  try {
    const [out] = await chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.__zumibotPick!.start() })
    return out?.result ?? null
  } finally {
    port.disconnect()
  }
}

function Pair({ onPaired }: { onPaired: (s: WebPickServer) => void }) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const connect = async (): Promise<void> => {
    const parsed = parseWebPickCode(code)
    if (!parsed) return setError('That is not a pair code. Copy the whole code from Settings.')
    setBusy(true)
    setError(null)
    try {
      // First, while the click still counts: Chrome asks the user, and only for this one server.
      if (!(await chrome.permissions.request({ origins: [serverPattern(parsed.origin)] })))
        return setError('Chrome needs your OK to reach your server.')
      const server = await pairWith(parsed.origin, parsed.secret, browserName(navigator.userAgent))
      await chrome.storage.local.set({ server })
      onPaired(server)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="wp"
      onSubmit={(e) => {
        e.preventDefault()
        void connect()
      }}
    >
      <h1>Connect to ZumiBot</h1>
      <p className="wp-hint">In ZumiBot open Settings, then Chrome extension, and press Make a code. Paste the code here.</p>
      <p className="wp-hint">
        Connected, this browser can read your chats, write in them and approve what your agents ask for, until you disconnect it. From the
        sites you visit, only elements you click are sent, with your message.
      </p>
      <label className="wp-field">
        Pair code
        <input value={code} autoComplete="off" spellCheck={false} data-testid="wp-code" onChange={(e) => setCode(e.target.value)} />
      </label>
      {error && (
        <p className="wp-note" role="alert">
          {error}
        </p>
      )}
      <button className="btn primary" disabled={busy || code.trim() === ''} data-testid="wp-connect">
        {busy ? 'Connecting…' : 'Connect'}
      </button>
    </form>
  )
}

type Frame = 'asking' | 'open' | WebPickCallError

/** The server's own panel page in a frame, and the picker it asks for. The page never gets the token, only one-time codes. */
function Shell({ server, onGone }: { server: WebPickServer; onGone: (why: string | null) => void }) {
  const [frame, setFrame] = useState<Frame>('asking')
  const [tries, setTries] = useState(0)
  const box = useRef<HTMLIFrameElement>(null)
  const windowId = useRef(-1)
  const picking = useRef<number | null>(null)
  // Said before the page listens (the shortcut opens the panel and picks at once): kept until it does.
  const queue = useRef<ShellMessage[] | null>([])

  const tell = useCallback(
    (m: ShellMessage): void => {
      if (queue.current && m.type !== 'code') queue.current.push(m)
      else box.current?.contentWindow?.postMessage(m, server.origin)
    },
    [server]
  )
  const fail = useCallback(
    (e: unknown): void => {
      const err = e instanceof WebPickCallError ? e : new WebPickCallError('refused', errorText(e))
      if (err.kind === 'revoked') onGone(err.message)
      else setFrame(err)
    },
    [onGone]
  )

  const pick = useCallback(
    async (tabId: number, clicked: boolean): Promise<void> => {
      picking.current = tabId
      tell({ type: 'picking', on: true })
      let note: string | null = null
      try {
        const got = await pickIn(tabId)
        if (!got) return
        const shot = await shoot(tabId, got).catch(() => null)
        if (shot === null) note = 'Chrome gave no picture of it. The rest of the element is here.'
        const pick: DraftPick = { key: crypto.randomUUID(), role: 'target', got, shot, picture: true, text: true }
        tell({ type: 'picked', pick })
      } catch {
        note = clicked ? CLOSED_PAGE : CLICK_ICON
      } finally {
        // A newer pick (the button clicked on another tab) keeps its own state.
        if (picking.current === tabId) {
          picking.current = null
          tell({ type: 'picking', on: false })
        }
        if (note) tell({ type: 'note', text: note })
      }
    },
    [tell]
  )
  const pickHere = useCallback(async (): Promise<void> => {
    const [tab] = await chrome.tabs.query({ active: true, windowId: windowId.current })
    if (tab?.id !== undefined) await pick(tab.id, false)
  }, [pick])
  const cancel = useCallback((): void => {
    const tabId = picking.current
    if (tabId === null) return
    chrome.scripting.executeScript({ target: { tabId }, func: () => globalThis.__zumibotPick?.cancel() }).catch(() => {
      picking.current = null
      tell({ type: 'picking', on: false })
    })
  }, [tell])

  // Asked once before the frame: a server that is off would show Chrome's own error page in it.
  useEffect(() => {
    let off = false
    setFrame('asking')
    openPanel(server).then(
      () => !off && setFrame('open'),
      (e) => !off && fail(e)
    )
    return () => {
      off = true
    }
  }, [server, tries, fail])
  useEffect(() => {
    const listen = (e: MessageEvent): void => {
      if (e.origin !== server.origin || e.source !== box.current?.contentWindow) return
      const m = panelMessage(e.data)
      if (m?.type === 'code') {
        queue.current ??= []
        openPanel(server).then((code) => tell({ type: 'code', code }), fail)
      } else if (m?.type === 'ready') {
        const waiting = queue.current ?? []
        queue.current = null
        waiting.forEach(tell)
      } else if (m?.type === 'pick') void pickHere()
      else if (m?.type === 'cancel') cancel()
    }
    window.addEventListener('message', listen)
    return () => window.removeEventListener('message', listen)
  }, [server, tell, fail, pickHere, cancel])
  // The toolbar button or the shortcut: left by the background script. With the panel already open both pick; the button that
  // only just opened it does not.
  useEffect(() => {
    let off = false
    const take = (raw: unknown, opening: boolean): void => {
      const arm = armFor(raw, windowId.current, Date.now())
      if (off || !arm) return
      void chrome.storage.session.remove('arm')
      if (arm.now || !opening) void pick(arm.tabId, true)
    }
    const changed = (c: Record<string, { newValue?: unknown }>): void => {
      if (c.arm?.newValue) take(c.arm.newValue, false)
    }
    void (async () => {
      windowId.current = (await chrome.windows.getCurrent()).id ?? -1
      if (off) return
      const { arm } = await chrome.storage.session.get('arm')
      take(arm, true)
      if (!off) chrome.storage.session.onChanged.addListener(changed)
    })()
    return () => {
      off = true
      chrome.storage.session.onChanged.removeListener(changed)
    }
  }, [pick])

  const disconnect = async (): Promise<void> => {
    // Best effort: a server that is off cannot be told, and Settings can remove this browser too.
    await unpair(server).catch(() => undefined)
    onGone(null)
  }
  return (
    <main className="wp-shell">
      {frame === 'open' ? (
        <iframe ref={box} src={server.origin + PANEL_PAGE} aria-label="ZumiBot" allow="clipboard-write" data-testid="wp-frame" />
      ) : (
        <div className="wp">
          {frame === 'asking' ? (
            <p className="wp-hint" role="status">
              Connecting…
            </p>
          ) : (
            <>
              <p className="wp-note" role="alert" data-testid="wp-error">
                {frame.message}
              </p>
              <button type="button" className="btn primary" data-testid="wp-retry" onClick={() => setTries((n) => n + 1)}>
                Try again
              </button>
            </>
          )}
        </div>
      )}
      <footer className="wp-foot">
        <span>{new URL(server.origin).host}</span>
        <button type="button" className="wp-link" data-testid="wp-disconnect" onClick={() => void disconnect()}>
          Disconnect
        </button>
      </footer>
    </main>
  )
}

export function Panel() {
  const [server, setServer] = useState<WebPickServer | null | undefined>(undefined)
  const [why, setWhy] = useState<string | null>(null)
  useEffect(() => {
    void chrome.storage.local.get('server').then((s) => setServer((s.server as WebPickServer | undefined) ?? null))
  }, [])
  const gone = useCallback(
    (reason: string | null): void => {
      void chrome.storage.local.remove('server')
      // The reach to that server goes with the pairing.
      if (server) void chrome.permissions.remove({ origins: [serverPattern(server.origin)] }).catch(() => undefined)
      setWhy(reason)
      setServer(null)
    },
    [server]
  )
  if (server === undefined) return null
  if (server) return <Shell server={server} onGone={gone} />
  return (
    <>
      {why && (
        <p className="wp-note" role="alert" data-testid="wp-gone">
          {why}
        </p>
      )}
      <Pair
        onPaired={(s) => {
          setWhy(null)
          setServer(s)
        }}
      />
    </>
  )
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { WEB_PICK_CAPS, WEB_PICK_ZIP, type WebPickBrowser, type WebPickView } from '@zumibot/shared/webPick'
import { api } from '../api'
import { errorMessage } from '../errors'
import { inviteExpiresText, lastUsedText } from '../state/peersForm'
import { isNotConnected } from '../state/resync'
import { useConnected } from '../useConnected'
import { ConfirmDialog } from './ConfirmDialog'

/** Settings › Chrome extension: get it, connect a browser with a one-time code, and remove one. */
export function ChromeSettings() {
  const [view, setView] = useState<WebPickView | null>(null)
  const [issued, setIssued] = useState<{ code: string; expiresAt: number } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<WebPickBrowser | null>(null)
  // Outlives renders: a slow answer must not overwrite a newer view.
  const gen = useRef(0)

  const connected = useConnected()
  const load = useCallback(async (): Promise<void> => {
    const g = ++gen.current
    try {
      const v = await api.webPick.list()
      if (g === gen.current) setView(v)
    } catch (e) {
      if (g === gen.current && !isNotConnected(e)) setError(errorMessage(e))
    }
  }, [])
  // Asked again on each reconnect: a change pushed while the socket was down is missed.
  useEffect(() => {
    if (!connected) return
    void load()
    return api.webPick.onChanged((v) => {
      gen.current++
      setView(v)
      setIssued(null) // the code was used, or the list changed under it: a new one is a click away
    })
  }, [connected, load])

  useEffect(() => {
    if (!issued) return
    const t = setInterval(() => {
      const at = Date.now()
      setNow(at)
      if (issued.expiresAt <= at) setIssued(null)
    }, 5000)
    return () => clearInterval(t)
  }, [issued])
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])

  const act = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const pair = (): Promise<void> =>
    act(async () => {
      const r = await api.webPick.pair()
      setNow(Date.now())
      setIssued(r)
    })
  const remove = (id: string): Promise<void> =>
    act(async () => {
      const v = await api.webPick.remove(id)
      gen.current++
      setView(v)
    })
  const copy = (text: string): void => {
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => setCopied(false) // the clipboard can be denied; the code stays on screen to select
    )
  }

  return (
    <div data-testid="settings-chrome">
      <p className="set-intro">
        Your agents beside any page: chat with them in Chrome’s side panel, and click an element to tell one “fix this” or “build one like
        this”. Of the sites you visit, only elements you click are sent, with your message, after you have seen them. An agent can also use
        the tab beside the panel, but only after you allow it for that message.
      </p>
      {error !== null && (
        <p className="set-note bad" role="alert" data-testid="chrome-error">
          {error}
        </p>
      )}

      <div className="set-card">
        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Get the extension</span>
            <span className="set-hint">For Chrome and Edge on a computer.</span>
          </span>
          <a className="btn small" href={WEB_PICK_ZIP} download data-testid="chrome-download">
            Download
          </a>
        </div>
        <div className="set-block">
          <ol className="set-hint chrome-steps" data-testid="chrome-steps">
            <li>Download it and unzip it into a folder you keep.</li>
            <li>
              Open <code>chrome://extensions</code> (Edge: <code>edge://extensions</code>) and turn on Developer mode.
            </li>
            <li>
              Press Load unpacked and choose the folder <code>zumibot-chrome-extension</code>. It looks empty in that window: only folders
              are listed there.
            </li>
            <li>Pin ZumiBot from the puzzle menu in the toolbar, click it, and paste a code from below.</li>
          </ol>
          <p className="set-hint">
            The button opens the panel; with the panel open it picks an element, and Alt+Shift+Z does both. When the panel asks for a newer
            extension, download it into the same folder and press reload in <code>chrome://extensions</code>.
          </p>
        </div>
        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Connect a browser</span>
            <span className="set-hint">
              Makes a code to paste into the extension. A connected browser can read your chats, write in them and approve what agents ask
              for, until you remove it here. It cannot open your vault or terminals, and can change only a few display settings.
            </span>
          </span>
          <button type="button" className="btn small" data-testid="chrome-pair" disabled={busy} onClick={() => void pair()}>
            Make a code
          </button>
        </div>
        {issued && (
          <div className="set-block" data-testid="chrome-issued">
            <div className="set-key">
              <input
                className="field"
                readOnly
                aria-label="Pair code"
                data-testid="chrome-code"
                value={issued.code}
                onFocus={(e) => e.currentTarget.select()}
              />
              <button type="button" className="btn small" data-testid="chrome-code-copy" onClick={() => copy(issued.code)}>
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="set-hint">
              Paste it into the extension within {WEB_PICK_CAPS.codeMs / 60_000} minutes. It works once and is shown only here.{' '}
              {inviteExpiresText(issued.expiresAt, now)}
            </p>
          </div>
        )}
      </div>

      <h2 className="set-group">Connected browsers</h2>
      {view && view.browsers.length === 0 && (
        <p className="set-hint" data-testid="chrome-empty">
          None yet.
        </p>
      )}
      {view && view.browsers.length > 0 && (
        <div className="set-card">
          {view.browsers.map((b) => (
            <div key={b.id} className="set-row" data-testid="chrome-browser" data-id={b.id}>
              <span className="set-text">
                <span className="set-name">{b.name}</span>
                <span className="set-hint">{lastUsedText(b.lastUsedAt, now)}</span>
              </span>
              <button type="button" className="btn small danger" disabled={busy} data-testid="chrome-remove" onClick={() => setConfirm(b)}>
                Remove
              </button>
            </div>
          ))}
        </div>
      )}
      {confirm && (
        <ConfirmDialog
          title={`Remove ${confirm.name}?`}
          message="Its panel closes at once and it can no longer open your chats. To use it again, connect it with a new code."
          buttons={[
            { label: 'Cancel', value: 'cancel' },
            { label: 'Remove', value: 'remove', danger: true }
          ]}
          onResolve={(v) => {
            if (v === 'remove') void remove(confirm.id)
            setConfirm(null)
          }}
        />
      )}
    </div>
  )
}

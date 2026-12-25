import { useEffect, useState } from 'react'
import { LOCAL_PRESETS, LOCAL_TEXT, LOCAL_TOKEN_MAX, localAddress, type LocalCheck, type LocalStatus } from '@zumibot/shared/localModels'
import { api } from '../api'
import { errorMessage } from '../errors'
import { LOCAL_SERVER_LABEL, modelLine } from '../state/localModels'
import { isNotConnected } from '../state/resync'
import { useConnected } from '../useConnected'
import { OllamaRuntimeSection } from './OllamaRuntimeSection'

/** The model server's address and token, and what it serves. The token goes to the server once and is never shown again. */
export function LocalModelsSettings() {
  const [status, setStatus] = useState<LocalStatus | null>(null)
  const [address, setAddress] = useState('')
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const [check, setCheck] = useState<LocalCheck | null>(null)

  // Asked again on each reconnect; one cut off by a drop is not an error, the reconnect asks again.
  const connected = useConnected()
  useEffect(() => {
    if (!connected) return
    api.local.status().then(
      (s) => {
        setStatus(s)
        // A reconnect must not wipe what is being typed.
        setAddress((typed) => typed || (s.address ?? ''))
      },
      (e) => {
        if (!isNotConnected(e)) setNote({ ok: false, text: errorMessage(e) })
      }
    )
  }, [connected])

  // Never rejects (a failure becomes the note), so callers leave it unawaited.
  const run = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setNote(null)
    setCheck(null)
    try {
      await fn()
    } catch (e) {
      setNote({ ok: false, text: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }
  const test = async (): Promise<void> => {
    const r = await api.local.check()
    setCheck(r)
    if (!r.ok) setNote({ ok: false, text: r.error })
    else if (r.models.length === 0) setNote({ ok: false, text: `${LOCAL_SERVER_LABEL[r.kind]} answered, but it has no models yet.` })
    else setNote({ ok: true, text: `${LOCAL_SERVER_LABEL[r.kind]} answered.` })
  }
  const save = async (): Promise<void> => {
    const next = localAddress(address)
    if (next === null) return setNote({ ok: false, text: LOCAL_TEXT.address })
    const s = await api.local.save({ address: next, ...(token.trim() ? { token: token.trim() } : {}) })
    setStatus(s)
    setAddress(s.address ?? '')
    setToken('')
    await test()
  }
  const removeToken = async (): Promise<void> => {
    setStatus(await api.local.save({ token: null }))
    setNote({ ok: true, text: 'Token removed.' })
  }

  return (
    <div data-testid="settings-local">
      <p className="set-intro">
        Run agents on a model on the machine ZumiBot runs on, with Ollama or LM Studio. ZumiBot does not send their chats to hosted models.
        Save an address here, then set an agent&apos;s engine to Local in Agent Studio.
      </p>
      <h2 className="set-group">Model server</h2>
      <div className="set-card">
        <form
          className="set-block"
          onSubmit={(e) => {
            e.preventDefault()
            if (address.trim()) void run(save)
          }}
        >
          <div className="set-actions" role="group" aria-label="Server type">
            {(Object.keys(LOCAL_PRESETS) as (keyof typeof LOCAL_PRESETS)[]).map((k) => (
              <button
                key={k}
                type="button"
                className="btn small"
                aria-pressed={address === LOCAL_PRESETS[k]}
                data-testid={`local-preset-${k}`}
                onClick={() => setAddress(LOCAL_PRESETS[k])}
              >
                {LOCAL_SERVER_LABEL[k]}
              </button>
            ))}
          </div>
          <div className="set-key">
            <input
              className="field mono"
              data-testid="local-address"
              aria-label="Server address"
              placeholder={LOCAL_PRESETS.ollama}
              autoComplete="off"
              spellCheck={false}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </div>
          <div className="set-key">
            <input
              type="password"
              className="field"
              data-testid="local-token"
              aria-label="Server token"
              placeholder={status?.tokenSet ? 'A token is saved. Paste a new one to replace it' : 'Token, only if your server asks for one'}
              autoComplete="off"
              spellCheck={false}
              maxLength={LOCAL_TOKEN_MAX}
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <button type="submit" className="btn primary" data-testid="local-save" disabled={busy || !address.trim()}>
              Save
            </button>
          </div>
          {status?.address && (
            <div className="set-actions">
              <button type="button" className="btn small" data-testid="local-test" disabled={busy} onClick={() => void run(test)}>
                Test
              </button>
              {status.tokenSet && (
                <button
                  type="button"
                  className="btn small"
                  data-testid="local-token-remove"
                  disabled={busy}
                  onClick={() => void run(removeToken)}
                >
                  Remove token
                </button>
              )}
            </div>
          )}
          {note && (
            <p className={note.ok ? 'set-note' : 'set-note bad'} role="status" data-testid="local-note">
              {note.text}
            </p>
          )}
        </form>
      </div>
      {check?.ok && check.models.length > 0 && (
        <>
          <h2 className="set-group">Models on this server</h2>
          <div className="set-card" data-testid="local-models">
            {check.models.map((m) => (
              <div key={m.id} className="set-row">
                <span className="set-text">
                  <span className="set-label mono">{m.id}</span>
                  <span className="set-hint">{modelLine(m)}</span>
                </span>
              </div>
            ))}
          </div>
        </>
      )}
      <p className="set-foot">
        Agents need a context of at least 8,000 tokens to chat and 32,000 for cards. Set it in Ollama or LM Studio.
      </p>
      <OllamaRuntimeSection />
    </div>
  )
}

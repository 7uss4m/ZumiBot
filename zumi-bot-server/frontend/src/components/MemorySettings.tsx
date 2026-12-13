import { useEffect, useState } from 'react'
import {
  DEFAULT_LIVE_VOICE_SETTINGS,
  type LiveVoiceMemoryProvider,
  type LiveVoiceSettings
} from '@zumibot/shared/liveVoice'
import { api } from '../api'
import { errorMessage } from '../errors'
import { useConnected } from '../useConnected'

/** Dedicated Settings > Memory tab backed by the shared live-voice/semantic memory settings. */
export function MemorySettings() {
  const [live, setLive] = useState<LiveVoiceSettings>(DEFAULT_LIVE_VOICE_SETTINGS)
  const [memoryToken, setMemoryToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const connected = useConnected()

  useEffect(() => {
    if (!connected) return
    api.liveVoice.getSettings().then(setLive, () => {})
  }, [connected])

  const update = <K extends keyof LiveVoiceSettings>(k: K, v: LiveVoiceSettings[K]) => {
    setLive((cur) => ({ ...cur, [k]: v }))
    setNote(null)
  }

  const save = async (clearToken = false) => {
    if (busy) return
    setBusy(true)
    setNote(null)
    try {
      const saved = await api.liveVoice.saveSettings(
        {
          ...live,
          ...(clearToken ? { memoryToken: null } : memoryToken.trim() ? { memoryToken: memoryToken.trim() } : {})
        },
        false
      )
      setLive(saved)
      setMemoryToken('')
      setNote({ ok: true, text: clearToken ? 'Memory token cleared.' : 'Memory settings saved.' })
    } catch (e) {
      setNote({ ok: false, text: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="settings-section">
      <div className="set-group">
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Per-turn semantic memory recall</span>
            <span className="set-hint">
              Queries an external Mem0 or CortexDB server before each turn and injects matching per-agent + shared facts automatically.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={live.memoryRecall}
            onChange={(e) => {
              const on = e.target.checked
              setLive((cur) => ({
                ...cur,
                memoryRecall: on,
                memoryProvider: on && cur.memoryProvider === 'none' ? 'mem0' : cur.memoryProvider
              }))
              setNote(null)
            }}
          />
        </label>

        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Memory provider</span>
            <span className="set-hint">Choose your semantic memory backend.</span>
          </span>
          <select
            className="field"
            value={live.memoryProvider}
            onChange={(e) => update('memoryProvider', e.target.value as LiveVoiceMemoryProvider)}
          >
            <option value="mem0">Mem0 HTTP server</option>
            <option value="cortexdb">CortexDB / OpenHuman RPC</option>
            <option value="none">None</option>
          </select>
        </label>

        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Memory endpoint URL</span>
            <span className="set-hint">Base URL of your Mem0 server or CortexDB RPC endpoint.</span>
          </span>
          <input
            type="url"
            className="field"
            placeholder="https://mem0.example.com"
            value={live.memoryUrl}
            onChange={(e) => update('memoryUrl', e.target.value)}
            style={{ width: 240 }}
          />
        </label>

        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Recall in regular chats too</span>
            <span className="set-hint">
              Also auto-inject matching memories before Claude, Antigravity, Codex, and Ollama chat turns (deduplicated per chat).
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={live.memoryChatRecall}
            onChange={(e) => update('memoryChatRecall', e.target.checked)}
          />
        </label>

        {live.memoryProvider === 'mem0' && (
          <label className="set-row">
            <span className="set-text">
              <span className="set-label">Expose Mem0 MCP tools to agents</span>
              <span className="set-hint">
                Attaches mem0_search, mem0_add, mem0_list, and mem0_delete scoped to each agent automatically.
              </span>
            </span>
            <input
              type="checkbox"
              role="switch"
              className="switch"
              checked={live.memoryMcp}
              onChange={(e) => update('memoryMcp', e.target.checked)}
            />
          </label>
        )}

        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Include shared user facts</span>
            <span className="set-hint">
              Combine each agent&apos;s private memories with your shared user profile during recall.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={live.memoryIncludeShared}
            onChange={(e) => update('memoryIncludeShared', e.target.checked)}
          />
        </label>

        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Memory API key / bearer token</span>
            <span className="set-hint">{live.hasMemoryToken ? 'Token saved.' : 'Optional authentication token.'}</span>
          </span>
          <span className="set-actions">
            <input
              type="password"
              className="field"
              placeholder={live.hasMemoryToken ? 'Replace token…' : 'API key or token…'}
              value={memoryToken}
              onChange={(e) => setMemoryToken(e.target.value)}
              style={{ width: 170 }}
            />
            {live.hasMemoryToken && (
              <button type="button" className="btn small" disabled={busy} onClick={() => void save(true)}>
                Clear
              </button>
            )}
          </span>
        </div>
      </div>

      <div className="set-actions" style={{ marginTop: 12 }}>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void save(false)}>
          {busy ? 'Saving…' : 'Save memory settings'}
        </button>
      </div>

      {note && (
        <p className={`set-note ${note.ok ? 'ok' : 'err'}`} style={{ marginTop: 10 }}>
          {note.text}
        </p>
      )}
    </section>
  )
}

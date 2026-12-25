import { useEffect, useState } from 'react'
import { DEFAULT_LIVE_VOICE_SETTINGS, type LiveVoiceState, type LocalRuntimeStatus } from '@zumibot/shared/liveVoice'
import { api } from '../api'

const RECOMMENDED_MODELS = [
  { id: 'qwen3:4b', label: 'Qwen 3 4B', meta: '~2.5 GB · Fast on CPU, great for voice & cleanup' },
  { id: 'qwen3:8b', label: 'Qwen 3 8B', meta: '~5.0 GB · Smarter reasoning & tool calling' },
  { id: 'gemma4:e4b', label: 'Gemma 4 E4B', meta: '~5.0 GB · Strong general assistant on 16+ GB RAM' },
  { id: 'llama3.2:3b', label: 'Llama 3.2 3B', meta: '~2.0 GB · Ultra-lightweight fallback' }
] as const

/**
 * Settings › Local models' second half: the Ollama server itself (start, stop, pull, unload) and the offline speech runtime.
 * It was the fork's own Local AI page; the fork's Ollama engine is folded into Local, so the page went with it.
 */
export function OllamaRuntimeSection() {
  const [rt, setRt] = useState<LocalRuntimeStatus | null>(null)
  const [voiceState, setVoiceState] = useState<LiveVoiceState | null>(null)
  const [ollamaUrl, setOllamaUrl] = useState(DEFAULT_LIVE_VOICE_SETTINGS.ollamaUrl)
  const [customModel, setCustomModel] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)

  const refresh = () => {
    void api.liveVoice
      .checkRuntime()
      .then(setRt)
      .catch(() => {})
    void api.liveVoice
      .status()
      .then(setVoiceState)
      .catch(() => {})
  }

  useEffect(() => {
    refresh()
    void api.liveVoice
      .getSettings()
      .then((s) => setOllamaUrl(s.ollamaUrl))
      .catch(() => {})
    return api.liveVoice.onState(setVoiceState)
  }, [])

  useEffect(() => {
    if (!rt?.installing) return
    const timer = setInterval(refresh, 1500)
    return () => clearInterval(timer)
  }, [rt?.installing])

  const runStartOllama = async () => {
    setBusy(true)
    setNote(null)
    try {
      const next = await api.liveVoice.startOllama()
      setRt(next)
      setNote(
        next.ollamaRunning
          ? { ok: true, text: 'Ollama server started and ready.' }
          : { ok: false, text: 'Could not start Ollama. Make sure it is installed and on your PATH.' }
      )
    } catch (err) {
      setNote({ ok: false, text: err instanceof Error ? err.message : 'Failed to start Ollama.' })
    } finally {
      setBusy(false)
    }
  }

  const runStopOllama = async () => {
    setBusy(true)
    setNote(null)
    try {
      const next = await api.liveVoice.stopOllama()
      setRt(next)
      setNote({ ok: true, text: 'Ollama server stopped.' })
    } catch (err) {
      setNote({ ok: false, text: err instanceof Error ? err.message : 'Failed to stop Ollama.' })
    } finally {
      setBusy(false)
    }
  }

  const runUnload = async (model: string) => {
    setBusy(true)
    setNote(null)
    try {
      const next = await api.liveVoice.unloadOllamaModel(model)
      setRt(next)
      setNote({ ok: true, text: `Unloaded ${model} from memory.` })
    } catch (err) {
      setNote({ ok: false, text: err instanceof Error ? err.message : `Failed to unload ${model}.` })
    } finally {
      setBusy(false)
    }
  }

  const runPull = async (model: string) => {
    const clean = model.trim()
    if (!clean) return
    setBusy(true)
    setNote(null)
    try {
      const next = await api.liveVoice.pullOllamaModel(clean)
      setRt(next)
      setCustomModel('')
      setNote({ ok: true, text: `Pulling ${clean}… watch the log below.` })
    } catch (err) {
      setNote({ ok: false, text: err instanceof Error ? err.message : `Failed to pull ${clean}.` })
    } finally {
      setBusy(false)
    }
  }

  const runInstallSpeech = async () => {
    setBusy(true)
    setNote(null)
    try {
      const next = await api.liveVoice.installLocal()
      setRt(next)
      setNote({ ok: true, text: 'Installing local speech runtime (venv + Qwen3-ASR + Smart Turn + Kokoro)…' })
    } catch (err) {
      setNote({ ok: false, text: err instanceof Error ? err.message : 'Install failed.' })
    } finally {
      setBusy(false)
    }
  }

  const saveUrl = async () => {
    setBusy(true)
    setNote(null)
    try {
      const saved = await api.liveVoice.saveSettings({ ollamaUrl: ollamaUrl.trim() || DEFAULT_LIVE_VOICE_SETTINGS.ollamaUrl }, false)
      setOllamaUrl(saved.ollamaUrl)
      refresh()
      setNote({ ok: true, text: 'Ollama URL saved.' })
    } catch (err) {
      setNote({ ok: false, text: err instanceof Error ? err.message : 'Failed to save URL.' })
    } finally {
      setBusy(false)
    }
  }

  const installed = new Set(rt?.ollamaModels ?? [])
  const loadedMap = new Map((rt?.ollamaLoaded ?? []).map((m) => [m.name, m.sizeGb]))

  return (
    <div data-testid="settings-local-ai">
      <p className="set-intro">
        Start Ollama, pull and unload its models, and set up the offline speech runtime. A pulled model shows in the list above for Local
        agents, and in <strong>Settings › Voice</strong> for dictation clean-up.
      </p>

      <h2 className="set-group">Ollama server</h2>
      <div className="set-card">
        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Server status</span>
            <span className="set-hint">
              {rt === null
                ? 'Checking…'
                : rt.ollamaRunning
                  ? `Running (${rt.ollamaModels.length} model${rt.ollamaModels.length === 1 ? '' : 's'} installed · ${rt.ramGb} GB RAM)`
                  : rt.ollamaInstalled
                    ? `Stopped (${rt.ramGb} GB RAM · recommended: ${rt.recommendedOllama})`
                    : 'Ollama CLI not found on PATH. Install from ollama.com.'}
            </span>
          </span>
          <span className="set-actions">
            {rt?.ollamaRunning ? (
              <button type="button" className="btn small" disabled={busy} onClick={() => void runStopOllama()}>
                Stop
              </button>
            ) : (
              <button
                type="button"
                className="btn small primary"
                disabled={busy || !rt?.ollamaInstalled}
                onClick={() => void runStartOllama()}
              >
                Start Ollama
              </button>
            )}
            <button type="button" className="btn small" disabled={busy} onClick={refresh}>
              Refresh
            </button>
          </span>
        </div>

        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Ollama URL</span>
            <span className="set-hint">Used by local Ollama agents, voice cleanup, and live voice.</span>
          </span>
          <span className="set-actions">
            <input
              type="text"
              className="field"
              aria-label="Ollama URL"
              value={ollamaUrl}
              onChange={(e) => setOllamaUrl(e.target.value)}
              style={{ width: 210 }}
            />
            <button type="button" className="btn small" disabled={busy} onClick={() => void saveUrl()}>
              Save
            </button>
          </span>
        </div>
      </div>

      <h2 className="set-group">Ollama models</h2>
      <div className="set-card">
        {rt && rt.ollamaModels.length > 0 && (
          <div className="set-block">
            <span className="set-label">Installed models</span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
              {rt.ollamaModels.map((m) => {
                const loadedGb = loadedMap.get(m)
                return (
                  <div key={m} className="set-row" style={{ padding: '6px 0' }}>
                    <span className="set-text">
                      <span className="set-label mono">{m}</span>
                      <span className="set-hint">{loadedGb !== undefined ? `Loaded in memory (${loadedGb} GB)` : 'Installed on disk'}</span>
                    </span>
                    {loadedGb !== undefined && (
                      <button type="button" className="btn small" disabled={busy} onClick={() => void runUnload(m)}>
                        Unload
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        <div className="set-block">
          <span className="set-label">Recommended models</span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
            {RECOMMENDED_MODELS.map((m) => {
              const has = installed.has(m.id)
              return (
                <div key={m.id} className="set-row" style={{ padding: '6px 0' }}>
                  <span className="set-text">
                    <span className="set-label">
                      {m.label} {rt?.recommendedOllama === m.id && <span className="set-hint">(Recommended)</span>}
                    </span>
                    <span className="set-hint">{m.meta}</span>
                  </span>
                  <button
                    type="button"
                    className={`btn small${has ? '' : ' primary'}`}
                    disabled={busy || rt?.installing || !rt?.ollamaInstalled}
                    onClick={() => void runPull(m.id)}
                  >
                    {has ? 'Re-pull' : 'Pull'}
                  </button>
                </div>
              )
            })}
          </div>
        </div>

        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Pull custom model</span>
            <span className="set-hint">Any Ollama tag (e.g. deepseek-r1:8b, mistral:7b).</span>
          </span>
          <span className="set-actions">
            <input
              type="text"
              className="field"
              placeholder="model:tag"
              value={customModel}
              onChange={(e) => setCustomModel(e.target.value)}
              style={{ width: 170 }}
            />
            <button
              type="button"
              className="btn small"
              disabled={busy || rt?.installing || !customModel.trim() || !rt?.ollamaInstalled}
              onClick={() => void runPull(customModel)}
            >
              Pull
            </button>
          </span>
        </div>
      </div>

      <h2 className="set-group">Local speech runtime (STT + TTS)</h2>
      <div className="set-card">
        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Offline voice stack</span>
            <span className="set-hint">
              Python venv: {rt?.pythonFound ? 'Ready' : 'Missing'} · Qwen3-ASR: {rt?.sttModelFound ? 'Ready' : 'Missing'} · Smart Turn:{' '}
              {rt?.turnModelFound ? 'Ready' : 'Missing'}
              {voiceState?.running ? ` · Live Voice: ${voiceState.phase}` : ''}
            </span>
          </span>
          <button type="button" className="btn small primary" disabled={busy || rt?.installing} onClick={() => void runInstallSpeech()}>
            {rt?.installing ? 'Installing…' : rt?.pythonFound && rt?.sttModelFound ? 'Reinstall' : 'Install runtime'}
          </button>
        </div>
        {rt?.installLog && (
          <pre
            className="set-block mono"
            style={{
              maxHeight: 180,
              overflow: 'auto',
              fontSize: 11,
              whiteSpace: 'pre-wrap',
              background: 'var(--bg-subtle, rgba(0,0,0,0.2))',
              padding: 10,
              borderRadius: 6
            }}
          >
            {rt.installLog}
          </pre>
        )}
      </div>

      {note && (
        <p className={`set-note ${note.ok ? 'ok' : 'bad'}`} role="status">
          {note.text}
        </p>
      )}
    </div>
  )
}

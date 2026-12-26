import { useEffect, useState } from 'react'
import { displayName } from '@zumibot/shared/frontmatter'
import {
  DEFAULT_WAKE_PHRASE,
  DEFAULT_WAKE_THRESHOLD,
  WAKE_PHRASE_PRESETS,
  type IslandSettings as IslandPrefs
} from '@zumibot/shared/island'
import type { AgentSummary } from '@zumibot/shared/types'
import {
  SPEECH_MODELS,
  SPEECH_PREVIEW_TEXT,
  SPEECH_SPEEDS,
  SPEECH_VOICES,
  TALK_PHRASES_MAX,
  TALK_PHRASE_MAX,
  VOICE_KEY_MAX,
  type LocalSttModel,
  type VoiceCheck,
  type SpeechModel,
  type VoiceClean,
  type VoiceLocal,
  type VoiceProvider,
  type VoiceSpeech,
  type VoiceStatus,
  type VoiceTalk
} from '@zumibot/shared/voice'
import {
  DEFAULT_LIVE_VOICE_SETTINGS,
  JARVIS_CONTEXT_PRESET,
  JARVIS_PERSONA_PRESET,
  type LiveVoiceBrainEngine,
  type LiveVoiceBrainFiles,
  type LiveVoiceMemoryProvider,
  type LiveVoiceMode,
  type LiveVoicePipeline,
  type LiveVoiceSettings,
  type LiveVoiceTtsBackend,
  type LocalRuntimeStatus
} from '@zumibot/shared/liveVoice'
import { api } from '../api'
import { errorMessage } from '../errors'
import { hotkeyFromKey, wakeStatusLine } from '../state/islandSettings'
import { isNotConnected } from '../state/resync'
import type { SettingsSection } from '../state/route'
import { useConnected } from '../useConnected'
import {
  addPhrase,
  aliasAgents,
  cleanAliases,
  removePhrase,
  sameAliases,
  setPhrase,
  talkAgents,
  type AliasDraft
} from '../state/talkSettings'
import { SearchSelect } from './SearchSelect'
import { SpeakButton } from './SpeakButton'

const MODEL_COPY: Record<SpeechModel, string> = {
  'elevenlabs/eleven-flash-v2.5': 'Flash v2.5: fast, $40 per million characters',
  'elevenlabs/eleven-multilingual-v2': 'Multilingual v2: more natural, $80 per million characters'
}
const PREVIEW_ID = 'settings-speech-preview'
const PREVIEW_TEXT = SPEECH_PREVIEW_TEXT
const voiceName = (v: string): string => v.charAt(0).toUpperCase() + v.slice(1)
import type { Effort } from '@zumibot/shared/chatRun'
import { voiceEffortOptions } from '../state/runPickers'

const CHECK_COPY: Record<Exclude<VoiceCheck, { ok: true }>['reason'], string> = {
  invalid: 'OpenRouter refused the key.',
  unreachable: "Couldn't reach OpenRouter.",
  nokey: 'No key saved.',
  'local-missing': 'Local speech runtime or STT model is not installed yet. Install it in Settings › Local AI.'
}

const CLAUDE_MODELS = ['sonnet', 'opus', 'haiku'] as const
const KOKORO_VOICES = [
  { id: 'bm_george', label: 'George — British Male (default)' },
  { id: 'bm_daniel', label: 'Daniel — British Male' },
  { id: 'bm_lewis', label: 'Lewis — British Male (deep)' },
  { id: 'bm_fable', label: 'Fable — British Neutral' },
  { id: 'am_michael', label: 'Michael — American Male' },
  { id: 'af_heart', label: 'Heart — American Female' }
] as const
const GEMINI_VOICES = ['Charon', 'Fenrir', 'Puck', 'Orus', 'Aoede', 'Kore'] as const
const FALLBACK_OLLAMA = ['qwen3:4b', 'qwen3:8b', 'gemma4:e4b'] as const

/** Unified Voice Settings: Wake Word & Hotkey + Voice Pipeline (Local vs Gemini Live) + Dedicated Voice Assistant Brain + STT & Cleanup + reading replies aloud. */
export function VoiceSettings({ agents, onSection }: { agents: AgentSummary[]; onSection?: (section: SettingsSection) => void }) {
  const island = api.desktop?.island
  const [islandPrefs, setIslandPrefs] = useState<IslandPrefs | null>(null)
  const [islandBusy, setIslandBusy] = useState(false)
  const [islandError, setIslandError] = useState<string | null>(null)
  const [recording, setRecording] = useState<'voice' | 'micMute' | 'voiceMute' | null>(null)
  const [taken, setTaken] = useState(false)
  const [wakeDraft, setWakeDraft] = useState('')
  const [wakeEditing, setWakeEditing] = useState(false)

  const [status, setStatus] = useState<VoiceStatus | null>(null)
  const [aliases, setAliases] = useState<AliasDraft | null>(null)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)

  const [live, setLive] = useState<LiveVoiceSettings>(DEFAULT_LIVE_VOICE_SETTINGS)
  const [brain, setBrain] = useState<LiveVoiceBrainFiles>({ persona: '', context: '' })
  const [brainOpen, setBrainOpen] = useState(false)
  const [brainTab, setBrainTab] = useState<'persona' | 'context'>('persona')
  const [brainNote, setBrainNote] = useState<string | null>(null)
  const [rt, setRt] = useState<LocalRuntimeStatus | null>(null)
  const [codexModels, setCodexModels] = useState<string[]>([])
  const [agyModels, setAgyModels] = useState<string[]>([])
  const [ollamaModels, setOllamaModels] = useState<string[]>([])
  const [geminiKey, setGeminiKey] = useState('')
  const [liveBusy, setLiveBusy] = useState(false)
  const [liveNote, setLiveNote] = useState<{ ok: boolean; text: string } | null>(null)

  const connected = useConnected()
  useEffect(() => {
    island?.get().then(setIslandPrefs, (e) => setIslandError(errorMessage(e)))
  }, [island])

  useEffect(() => {
    if (!island) return
    const reread = () => void island.get().then(setIslandPrefs, () => {})
    window.addEventListener('focus', reread)
    return () => window.removeEventListener('focus', reread)
  }, [island])

  useEffect(() => {
    if (!connected) return
    api.voice.status().then(
      (st) => {
        setStatus(st)
        setAliases((a) => a ?? st.talk.aliases)
      },
      (e) => {
        if (!isNotConnected(e)) setNote({ ok: false, text: errorMessage(e) })
      }
    )
    api.liveVoice.getSettings().then(setLive, () => {})
    api.liveVoice.getBrain().then(setBrain, () => {})
    api.liveVoice.checkRuntime().then(setRt, () => {})
    api.codexInfo().then((i) => setCodexModels(i.models), () => {})
    api.agyInfo().then((i) => setAgyModels(i.models), () => {})
    api.ollamaInfo().then((i) => setOllamaModels(i.models), () => {})
  }, [connected])

  const applyIsland = async (patch: Partial<IslandPrefs>): Promise<void> => {
    if (!island) return
    setIslandBusy(true)
    setIslandError(null)
    setTaken(false)
    try {
      const next = await island.set(patch)
      setIslandPrefs(next)
      setTaken(next.ok === false)
    } catch (e) {
      setIslandError(errorMessage(e))
    } finally {
      setIslandBusy(false)
    }
  }

  const test = async (): Promise<void> => {
    const r = await api.voice.check()
    setNote(
      r.ok
        ? { ok: true, text: status?.provider === 'local' ? 'Local speech-to-text runtime is ready.' : 'OpenRouter accepted the key.' }
        : { ok: false, text: CHECK_COPY[r.reason] }
    )
  }

  const run = (fn: () => Promise<void>) => async (): Promise<void> => {
    setBusy(true)
    setNote(null)
    try {
      await fn()
    } catch (e) {
      setNote({ ok: false, text: errorMessage(e) })
    } finally {
      setBusy(false)
    }
  }

  const saveKey = run(async () => {
    setStatus(await api.voice.set({ key }))
    setKey('')
    await test()
  })

  const removeKey = run(async () => {
    setStatus(await api.voice.set({ key: null }))
    setNote({ ok: true, text: 'Key removed.' })
  })

  const flip = (on: boolean): void => {
    if (!status) return
    setStatus({ ...status, enabled: on })
    api.voice.set({ enabled: on }).then(setStatus, (e) => {
      api.voice.status().then(setStatus, () => {})
      setNote({ ok: false, text: errorMessage(e) })
    })
  }

  const setProvider = (provider: VoiceProvider): void => {
    if (!status) return
    setStatus({ ...status, provider })
    api.voice.set({ provider }).then(setStatus, (e) => {
      api.voice.status().then(setStatus, () => {})
      setNote({ ok: false, text: errorMessage(e) })
    })
  }

  const saveLocal = (local: Partial<VoiceLocal>): void => {
    if (!status) return
    setStatus({ ...status, local: { ...status.local, ...local } })
    api.voice.set({ local }).then(setStatus, (e) => {
      api.voice.status().then(setStatus, () => {})
      setNote({ ok: false, text: errorMessage(e) })
    })
  }

  const saveTalk = (talk: Partial<VoiceTalk>): void => {
    api.voice.set({ talk }).then(setStatus, (e) => {
      api.voice.status().then(setStatus, () => {})
      setNote({ ok: false, text: errorMessage(e) })
    })
  }

  const saveClean = (clean: Partial<VoiceClean>): void => {
    if (!status) return
    setStatus({ ...status, clean: { ...status.clean, ...clean } })
    api.voice.set({ clean }).then(setStatus, (e) => {
      api.voice.status().then(setStatus, () => {})
      setNote({ ok: false, text: errorMessage(e) })
    })
  }
  const saveSpeech = (speech: Partial<VoiceSpeech>): void => {
    if (!status) return
    setStatus({ ...status, speech: { ...status.speech, ...speech } })
    api.voice.set({ speech }).then(setStatus, (e) => {
      api.voice.status().then(setStatus, () => {})
      setNote({ ok: false, text: errorMessage(e) })
    })
  }
  // Called after a phrase is typed or removed: nothing is sent unless the cleaned list differs from what is saved.
  const commitAliases = (d: AliasDraft): void => {
    if (status && !sameAliases(cleanAliases(d), status.talk.aliases)) saveTalk({ aliases: cleanAliases(d) })
  }

  const updateLive = <K extends keyof LiveVoiceSettings>(k: K, v: LiveVoiceSettings[K]) => {
    setLive((cur) => ({ ...cur, [k]: v }))
    setLiveNote(null)
  }

  const saveLive = async (restart: boolean, clearSecret?: 'gemini') => {
    if (liveBusy) return
    setLiveBusy(true)
    setLiveNote(null)
    try {
      const saved = await api.liveVoice.saveSettings(
        {
          ...live,
          ...(clearSecret === 'gemini' ? { geminiApiKey: null } : geminiKey.trim() ? { geminiApiKey: geminiKey.trim() } : {})
        },
        restart
      )
      setLive(saved)
      setGeminiKey('')
      setLiveNote({
        ok: true,
        text:
          clearSecret === 'gemini'
            ? 'Gemini API key cleared.'
            : restart
              ? 'Saved and restarted Voice Assistant.'
              : 'Voice settings saved.'
      })
    } catch (e) {
      setLiveNote({ ok: false, text: errorMessage(e) })
    } finally {
      setLiveBusy(false)
    }
  }

  const saveBrainFiles = async () => {
    setLiveBusy(true)
    setBrainNote(null)
    try {
      const saved = await api.liveVoice.saveBrain(brain)
      setBrain(saved)
      setBrainNote('Voice Assistant brain saved and synced.')
    } catch (e) {
      setBrainNote(errorMessage(e))
    } finally {
      setLiveBusy(false)
    }
  }

  const enabled = status?.enabled === true
  const isLocalStt = status?.provider === 'local'
  const talk = status?.talk
  const usable = talkAgents(agents)
  const isGemini = live.pipeline === 'gemini-live'
  const mergedOllama = Array.from(new Set([...ollamaModels, ...(rt?.ollamaModels ?? []), ...FALLBACK_OLLAMA])).filter(Boolean)
  const brainModels: string[] =
    live.brainEngine === 'claude'
      ? [...CLAUDE_MODELS]
      : live.brainEngine === 'codex'
        ? codexModels
        : agyModels

  const islandLocked = islandPrefs === null || islandBusy
  const activeWake = islandPrefs?.wakePhrase ?? DEFAULT_WAKE_PHRASE
  const wakeLine = wakeStatusLine(islandPrefs?.wakeStatus)

  return (
    <div data-testid="settings-voice">
      <p className="set-intro">
        Configure wake word, voice pipeline, your dedicated Voice Assistant brain, speech-to-text, and cleanup. Local models live in{' '}
        {onSection ? (
          <button type="button" className="set-link" onClick={() => onSection('local')}>
            Settings › Local models
          </button>
        ) : (
          'Settings › Local models'
        )}
        .
        {' '}The OpenRouter key also reads replies aloud.
      </p>

      {island && islandPrefs && (
        <>
          <h2 className="set-group">Wake word &amp; shortcut</h2>
          <div className="set-card">
            {islandPrefs.voiceHotkey !== undefined && (
              <div className="set-row">
                <span className="set-text">
                  <span className="set-label">Voice shortcut</span>
                  <span className="set-hint">Press it anywhere to talk in the island. Press it again to stop.</span>
                </span>
                <span className="set-actions">
                  <button
                    type="button"
                    className="btn small"
                    data-testid="island-hotkey"
                    disabled={islandLocked}
                    onClick={() => setRecording('voice')}
                    onBlur={() => setRecording(null)}
                    onKeyDown={(e) => {
                      if (recording !== 'voice') return
                      e.preventDefault()
                      if (e.key === 'Escape') {
                        setRecording(null)
                        return
                      }
                      const next = hotkeyFromKey(e)
                      if (next) {
                        setRecording(null)
                        void applyIsland({ voiceHotkey: next })
                      }
                    }}
                  >
                    {recording === 'voice' ? 'Press shortcut…' : (islandPrefs.voiceHotkey ?? 'Off')}
                  </button>
                  {islandPrefs.voiceHotkey !== null && (
                    <button
                      type="button"
                      className="btn small"
                      disabled={islandLocked}
                      onClick={() => void applyIsland({ voiceHotkey: null })}
                    >
                      Turn off
                    </button>
                  )}
                </span>
              </div>
            )}
            <div className="set-row">
              <span className="set-text">
                <span className="set-label">Mic mute shortcut</span>
                <span className="set-hint">Optional global shortcut to mute/unmute the Voice Assistant microphone (off by default).</span>
              </span>
              <span className="set-actions">
                <button
                  type="button"
                  className="btn small"
                  disabled={islandLocked}
                  onClick={() => setRecording('micMute')}
                  onBlur={() => setRecording(null)}
                  onKeyDown={(e) => {
                    if (recording !== 'micMute') return
                    e.preventDefault()
                    if (e.key === 'Escape') {
                      setRecording(null)
                      return
                    }
                    const next = hotkeyFromKey(e)
                    if (next) {
                      setRecording(null)
                      void applyIsland({ micMuteHotkey: next })
                    }
                  }}
                >
                  {recording === 'micMute' ? 'Press shortcut…' : (islandPrefs.micMuteHotkey ?? 'Off')}
                </button>
                {islandPrefs.micMuteHotkey && (
                  <button
                    type="button"
                    className="btn small"
                    disabled={islandLocked}
                    onClick={() => void applyIsland({ micMuteHotkey: null })}
                  >
                    Turn off
                  </button>
                )}
              </span>
            </div>
            <div className="set-row">
              <span className="set-text">
                <span className="set-label">Voice mute shortcut</span>
                <span className="set-hint">Optional global shortcut to mute/unmute spoken replies while keeping text answers (off by default).</span>
              </span>
              <span className="set-actions">
                <button
                  type="button"
                  className="btn small"
                  disabled={islandLocked}
                  onClick={() => setRecording('voiceMute')}
                  onBlur={() => setRecording(null)}
                  onKeyDown={(e) => {
                    if (recording !== 'voiceMute') return
                    e.preventDefault()
                    if (e.key === 'Escape') {
                      setRecording(null)
                      return
                    }
                    const next = hotkeyFromKey(e)
                    if (next) {
                      setRecording(null)
                      void applyIsland({ voiceMuteHotkey: next })
                    }
                  }}
                >
                  {recording === 'voiceMute' ? 'Press shortcut…' : (islandPrefs.voiceMuteHotkey ?? 'Off')}
                </button>
                {islandPrefs.voiceMuteHotkey && (
                  <button
                    type="button"
                    className="btn small"
                    disabled={islandLocked}
                    onClick={() => void applyIsland({ voiceMuteHotkey: null })}
                  >
                    Turn off
                  </button>
                )}
              </span>
            </div>
            {taken && <p className="set-note bad set-block">That shortcut is taken by another app.</p>}

            {islandPrefs.liveListening !== undefined && (
              <>
                <label className="set-row">
                  <span className="set-text">
                    <span className="set-label">Live listening</span>
                    <span className="set-hint">
                      Say “{activeWake}” to wake ZumiBot locally. Nothing leaves your computer until heard.
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    className="switch"
                    data-testid="island-live-listening"
                    checked={islandPrefs.liveListening}
                    disabled={islandLocked}
                    onChange={(e) => void applyIsland({ liveListening: e.target.checked })}
                  />
                </label>
                {wakeLine !== null && (
                  <p className="set-note bad set-block" role="status" data-testid="island-wake-status">
                    {wakeLine}
                  </p>
                )}

                <div className="set-row">
                  <span className="set-text">
                    <span className="set-label">Wake word</span>
                    <span className="set-hint">Built-in local sherpa-onnx keyword spotter.</span>
                  </span>
                  <span className="set-actions">
                    {WAKE_PHRASE_PRESETS.map((preset) => {
                      const active = activeWake.toLowerCase() === preset.toLowerCase()
                      return (
                        <button
                          key={preset}
                          type="button"
                          className={`btn small${active ? ' primary' : ''}`}
                          disabled={islandLocked}
                          onClick={() => {
                            setWakeEditing(false)
                            void applyIsland({ wakePhrase: preset })
                          }}
                        >
                          {preset}
                        </button>
                      )
                    })}
                  </span>
                </div>

                <div className="set-row">
                  <span className="set-text">
                    <span className="set-label">Custom wake phrase</span>
                    <span className="set-hint">Any English phrase (2–40 letters/spaces).</span>
                  </span>
                  <span className="set-actions">
                    <input
                      type="text"
                      className="field"
                      aria-label="Custom wake phrase"
                      data-testid="island-wake-phrase"
                      value={wakeEditing ? wakeDraft : activeWake}
                      disabled={islandLocked}
                      onFocus={() => {
                        setWakeDraft(activeWake)
                        setWakeEditing(true)
                      }}
                      onChange={(e) => setWakeDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          setWakeEditing(false)
                          void applyIsland({ wakePhrase: wakeDraft })
                        }
                      }}
                      style={{ width: 170 }}
                    />
                    <button
                      type="button"
                      className="btn small"
                      disabled={islandLocked || !wakeEditing || !wakeDraft.trim()}
                      onClick={() => {
                        setWakeEditing(false)
                        void applyIsland({ wakePhrase: wakeDraft })
                      }}
                    >
                      Save
                    </button>
                  </span>
                </div>

                <div className="set-row">
                  <span className="set-text">
                    <span className="set-label">Wake sensitivity</span>
                    <span className="set-hint">
                      Threshold {(islandPrefs.wakeThreshold ?? DEFAULT_WAKE_THRESHOLD).toFixed(2)} — lower hears more easily, higher
                      reduces false wakes.
                    </span>
                  </span>
                  <span className="set-range">
                    <input
                      type="range"
                      min={0.1}
                      max={0.7}
                      step={0.05}
                      aria-label="Wake word sensitivity"
                      value={islandPrefs.wakeThreshold ?? DEFAULT_WAKE_THRESHOLD}
                      disabled={islandLocked}
                      onChange={(e) => void applyIsland({ wakeThreshold: Number(e.target.value) })}
                    />
                  </span>
                </div>
              </>
            )}
            {islandError && <p className="set-note bad set-block">{islandError}</p>}
          </div>
        </>
      )}

      <h2 className="set-group">Voice pipeline &amp; spoken replies</h2>
      <div className="set-card" data-testid="voice-live-settings">
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Spoken replies (two-way conversation)</span>
            <span className="set-hint">On: replies stream aloud via TTS. Off: silent one-shot voice requests.</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={live.spokenReplies}
            onChange={(e) => updateLive('spokenReplies', e.target.checked)}
          />
        </label>

        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Voice pipeline</span>
            <span className="set-hint">
              Local Speech uses your Voice Assistant Brain below; Gemini Live handles audio-in/out directly in the cloud.
            </span>
          </span>
          <span className="set-actions">
            <button
              type="button"
              className={`btn small${!isGemini ? ' primary' : ''}`}
              onClick={() => updateLive('pipeline', 'local' as LiveVoicePipeline)}
            >
              Local Speech
            </button>
            <button
              type="button"
              className={`btn small${isGemini ? ' primary' : ''}`}
              onClick={() => updateLive('pipeline', 'gemini-live' as LiveVoicePipeline)}
            >
              Gemini Live
            </button>
          </span>
        </div>

        {!isGemini ? (
          <>
            <label className="set-row">
              <span className="set-text">
                <span className="set-label">TTS voice (Kokoro local)</span>
                <span className="set-hint">Speaker voice used to read replies aloud.</span>
              </span>
              <select className="field" value={live.ttsVoice} onChange={(e) => updateLive('ttsVoice', e.target.value)}>
                {KOKORO_VOICES.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="set-row">
              <span className="set-text">
                <span className="set-label">TTS speed</span>
                <span className="set-hint">{live.ttsSpeed.toFixed(2)}× playback rate</span>
              </span>
              <span className="set-range">
                <input
                  type="range"
                  min={0.8}
                  max={1.4}
                  step={0.05}
                  value={live.ttsSpeed}
                  onChange={(e) => updateLive('ttsSpeed', Number(e.target.value))}
                />
              </span>
            </label>
            <label className="set-row">
              <span className="set-text">
                <span className="set-label">TTS runtime</span>
                <span className="set-hint">ONNX (lightweight CPU) or PyTorch.</span>
              </span>
              <select
                className="field"
                value={live.ttsBackend}
                onChange={(e) => updateLive('ttsBackend', e.target.value as LiveVoiceTtsBackend)}
              >
                <option value="onnx">ONNX (Recommended)</option>
                <option value="torch">PyTorch</option>
              </select>
            </label>
          </>
        ) : (
          <>
            <label className="set-row">
              <span className="set-text">
                <span className="set-label">Gemini Live model</span>
                <span className="set-hint">Native audio-to-audio model ID.</span>
              </span>
              <input
                type="text"
                className="field"
                value={live.geminiModel}
                onChange={(e) => updateLive('geminiModel', e.target.value)}
                style={{ width: 200 }}
              />
            </label>
            <label className="set-row">
              <span className="set-text">
                <span className="set-label">Gemini voice</span>
                <span className="set-hint">Cloud speaker voice.</span>
              </span>
              <select className="field" value={live.geminiVoice} onChange={(e) => updateLive('geminiVoice', e.target.value)}>
                {GEMINI_VOICES.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <div className="set-row">
              <span className="set-text">
                <span className="set-label">Gemini API key</span>
                <span className="set-hint">{live.hasGeminiKey ? 'Key saved.' : 'No key saved (or set GEMINI_API_KEY).'}</span>
              </span>
              <span className="set-actions">
                <input
                  type="password"
                  className="field"
                  placeholder={live.hasGeminiKey ? 'Replace key…' : 'AIza…'}
                  value={geminiKey}
                  onChange={(e) => setGeminiKey(e.target.value)}
                  style={{ width: 170 }}
                />
                {live.hasGeminiKey && (
                  <button type="button" className="btn small" disabled={liveBusy} onClick={() => void saveLive(false, 'gemini')}>
                    Clear
                  </button>
                )}
              </span>
            </div>
          </>
        )}

        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Default listening mode</span>
            <span className="set-hint">Live (open mic with AEC) or Wake (wait for wake word).</span>
          </span>
          <select
            className="field"
            value={live.defaultMode}
            onChange={(e) => updateLive('defaultMode', e.target.value as LiveVoiceMode)}
          >
            <option value="live">Live (open mic)</option>
            <option value="wake">Wake word standby</option>
          </select>
        </label>

        <label className="set-row">
          <span className="set-text">
            <span className="set-label">PipeWire Echo Cancellation (AEC)</span>
            <span className="set-hint">Prevents speaker output from interrupting the microphone.</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={live.aec}
            onChange={(e) => updateLive('aec', e.target.checked)}
          />
        </label>

        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Auto-start Voice Assistant</span>
            <span className="set-hint">Start the live voice engine automatically when ZumiBot launches locally.</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={live.autoStart}
            onChange={(e) => updateLive('autoStart', e.target.checked)}
          />
        </label>
      </div>

      {!isGemini && (
        <>
          <h2 className="set-group">Voice Assistant brain</h2>
          <div className="set-card">
            <label className="set-row">
              <span className="set-text">
                <span className="set-label">Brain engine</span>
                <span className="set-hint">
                  Powers the dedicated hidden Voice Assistant agent (can dispatch background tasks to any of your ZumiBot agents).
                </span>
              </span>
              <select
                className="field"
                value={live.brainEngine}
                onChange={(e) => {
                  const nextEngine = e.target.value as LiveVoiceBrainEngine
                  const defaultModel = nextEngine === 'claude' ? 'sonnet' : ''
                  setLive((cur) => ({ ...cur, brainEngine: nextEngine, brainModel: defaultModel }))
                  setLiveNote(null)
                }}
              >
                <option value="claude">Claude</option>
                <option value="codex">Codex</option>
                <option value="agy">Antigravity (agy)</option>
              </select>
            </label>

            <label className="set-row">
              <span className="set-text">
                <span className="set-label">Brain model</span>
                <span className="set-hint">Model used by the Voice Assistant on the selected engine.</span>
              </span>
              {brainModels.length > 0 ? (
                <select className="field" value={live.brainModel} onChange={(e) => updateLive('brainModel', e.target.value)}>
                  <option value="">Engine default</option>
                  {live.brainModel && !brainModels.includes(live.brainModel) && (
                    <option value={live.brainModel}>{live.brainModel}</option>
                  )}
                  {brainModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  className="field"
                  placeholder="Engine default"
                  value={live.brainModel}
                  onChange={(e) => updateLive('brainModel', e.target.value)}
                  style={{ width: 200 }}
                />
              )}
            </label>

            {voiceEffortOptions(live.brainEngine).length > 0 && (
              <label className="set-row">
                <span className="set-text">
                  <span className="set-label">Brain effort</span>
                  <span className="set-hint">
                    How much the Voice Assistant thinks before it answers. Lower is faster to speak. A level picked in the voice chat itself wins.
                  </span>
                </span>
                <select
                  className="field"
                  data-testid="voice-brain-effort"
                  value={voiceEffortOptions(live.brainEngine).some((o) => o.value === live.brainEffort) ? live.brainEffort : 'medium'}
                  onChange={(e) => updateLive('brainEffort', e.target.value as Effort)}
                >
                  {voiceEffortOptions(live.brainEngine).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <div className="set-row">
              <span className="set-text">
                <span className="set-label">Persona &amp; standing context</span>
                <span className="set-hint">Edit character, tone, form of address, and standing routines injected into every session.</span>
              </span>
              <button type="button" className="btn small" onClick={() => setBrainOpen((v) => !v)}>
                {brainOpen ? 'Hide brain files' : 'Edit brain files'}
              </button>
            </div>

            {brainOpen && (
              <div className="set-block brain-editor">
                <div className="brain-header">
                  <div className="brain-tabs" role="tablist" aria-label="Voice Assistant brain files">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={brainTab === 'persona'}
                      className={`brain-tab${brainTab === 'persona' ? ' active' : ''}`}
                      onClick={() => setBrainTab('persona')}
                    >
                      persona.md
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={brainTab === 'context'}
                      className={`brain-tab${brainTab === 'context' ? ' active' : ''}`}
                      onClick={() => setBrainTab('context')}
                    >
                      context.md
                    </button>
                  </div>
                  <span className="brain-meta">
                    {brainTab === 'persona'
                      ? 'Character, tone, form of address & spoken style'
                      : 'Standing projects, preferences & daily routines'}
                  </span>
                </div>

                {brainTab === 'persona' ? (
                  <textarea
                    className="field set-textarea"
                    aria-label="persona.md"
                    rows={9}
                    spellCheck={false}
                    value={brain.persona}
                    onChange={(e) => {
                      setBrain((b) => ({ ...b, persona: e.target.value }))
                      setBrainNote(null)
                    }}
                  />
                ) : (
                  <textarea
                    className="field set-textarea"
                    aria-label="context.md"
                    rows={9}
                    spellCheck={false}
                    value={brain.context}
                    onChange={(e) => {
                      setBrain((b) => ({ ...b, context: e.target.value }))
                      setBrainNote(null)
                    }}
                  />
                )}

                <div className="brain-actions">
                  <div className="set-actions" style={{ marginTop: 0 }}>
                    <button type="button" className="btn small primary" disabled={liveBusy} onClick={() => void saveBrainFiles()}>
                      Save brain files
                    </button>
                    <button
                      type="button"
                      className="btn small"
                      disabled={liveBusy}
                      onClick={() => {
                        setBrain({ persona: JARVIS_PERSONA_PRESET, context: JARVIS_CONTEXT_PRESET })
                        setBrainNote('Loaded Jarvis preset — click Save brain files to apply.')
                      }}
                    >
                      Load Jarvis preset
                    </button>
                    {brainNote && <span className="set-note" style={{ margin: 0 }}>{brainNote}</span>}
                  </div>
                  <span className="brain-meta">
                    {(brainTab === 'persona' ? brain.persona : brain.context).split('\n').length} lines
                  </span>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      <h2 className="set-group">Optional voice capabilities</h2>
      <div className="set-card">
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Smart utterance spotter &amp; control phrases</span>
            <span className="set-hint">
              Detects natural wake phrasings, stop/wait interrupts, conversation-end phrases, fresh-start resets, and filters echo/backchannels.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={live.smartSpotter}
            onChange={(e) => updateLive('smartSpotter', e.target.checked)}
          />
        </label>

        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Daily voice transcripts &amp; session carryover</span>
            <span className="set-hint">
              Saves private daily Markdown voice logs locally and carries recent exchanges into fresh voice sessions.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={live.conversationLog}
            onChange={(e) => updateLive('conversationLog', e.target.checked)}
          />
        </label>

        <div className="set-row">
          <span className="set-text">
            <span className="set-label">Semantic memory (Mem0 / CortexDB)</span>
            <span className="set-hint">Configured in the Memory settings tab.</span>
          </span>
          {onSection && (
            <button type="button" className="btn small" onClick={() => onSection('memory')}>
              Open Memory
            </button>
          )}
        </div>

        <div className="set-block">
          <span className="set-label" style={{ display: 'block', marginBottom: 6 }}>
            Phonetic corrections (heard -&gt; meant, one per line)
          </span>
          <textarea
            className="field set-textarea"
            style={{ minHeight: 84 }}
            placeholder={'Jon -> John\nZoomie -> Zumi'}
            value={live.heardCorrections}
            onChange={(e) => updateLive('heardCorrections', e.target.value)}
          />
        </div>

        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Desktop &amp; system helper CLIs</span>
            <span className="set-hint">
              Expose local volume/media/URL control, system health diagnostics, and safe file helpers to the Voice Assistant.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={live.desktopTools}
            onChange={(e) => updateLive('desktopTools', e.target.checked)}
          />
        </label>

        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Armed screen control (dotool)</span>
            <span className="set-hint">
              Safety-gated virtual mouse &amp; keyboard requiring explicit arming via voice-engine/tools/screen-arm and a window allowlist.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={live.screenControl}
            onChange={(e) => updateLive('screenControl', e.target.checked)}
          />
        </label>

        {live.screenControl && (
          <div className="set-block">
            <span className="set-label" style={{ display: 'block', marginBottom: 6 }}>
              Allowed window classes / titles (one per line; terminals &amp; password managers are always denied)
            </span>
            <textarea
              className="field set-textarea"
              style={{ minHeight: 84 }}
              placeholder={'firefox\ngoogle-chrome\ncode'}
              value={live.screenControlAllowlist}
              onChange={(e) => updateLive('screenControlAllowlist', e.target.value)}
            />
          </div>
        )}
      </div>

      <div className="set-footer">
        <button type="button" className="btn primary small" disabled={liveBusy} onClick={() => void saveLive(false)}>
          Save voice settings
        </button>
        <button type="button" className="btn small" disabled={liveBusy} onClick={() => void saveLive(true)}>
          Save &amp; restart Voice Assistant
        </button>
        {liveNote && (
          <p className={liveNote.ok ? 'set-note' : 'set-note bad'} role="status">
            {liveNote.text}
          </p>
        )}
      </div>

      <h2 className="set-group">Speech-to-text (STT) &amp; dictation</h2>
      <div className="set-card">
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Use voice input</span>
            <span className="set-hint">
              {!enabled
                ? 'Off: microphone buttons are hidden.'
                : isLocalStt
                  ? 'On (Local — offline).'
                  : status?.keySaved
                    ? 'On (OpenRouter cloud).'
                    : 'On, but add an OpenRouter key or switch to Local.'}
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="voice-enabled"
            checked={enabled}
            disabled={status === null}
            onChange={(e) => flip(e.target.checked)}
          />
        </label>

        <div className="set-row">
          <span className="set-text">
            <span className="set-label">STT provider</span>
            <span className="set-hint">Local offline models or OpenRouter (ElevenLabs Scribe v2).</span>
          </span>
          <span className="set-actions">
            <button
              type="button"
              className={`btn small${isLocalStt ? ' primary' : ''}`}
              disabled={status === null}
              onClick={() => setProvider('local')}
            >
              Local
            </button>
            <button
              type="button"
              className={`btn small${!isLocalStt ? ' primary' : ''}`}
              disabled={status === null}
              onClick={() => setProvider('openrouter')}
            >
              OpenRouter
            </button>
          </span>
        </div>

        {isLocalStt && status && (
          <>
            <label className="set-row">
              <span className="set-text">
                <span className="set-label">Local STT model</span>
                <span className="set-hint">Qwen3-ASR 0.6B (English + Arabic) or Canary 180M Flash (ultra-fast).</span>
              </span>
              <select
                className="field"
                aria-label="Local STT model"
                value={status.local.sttModel}
                onChange={(e) => saveLocal({ sttModel: e.target.value as LocalSttModel })}
              >
                <option value="qwen3-0.6b">Qwen3-ASR 0.6B (Multilingual)</option>
                <option value="canary-180m">Canary 180M Flash (Fast)</option>
              </select>
            </label>
            <label className="set-row">
              <span className="set-text">
                <span className="set-label">STT vocabulary bias</span>
                <span className="set-hint">Names and terms to recognize accurately.</span>
              </span>
              <input
                type="text"
                className="field"
                value={status.local.sttPrompt}
                onChange={(e) => saveLocal({ sttPrompt: e.target.value })}
                style={{ width: 240 }}
              />
            </label>
            <div className="set-row">
              <span className="set-text">
                <span className="set-label">Check local runtime</span>
                <span className="set-hint">Verify Python venv and local STT model are installed.</span>
              </span>
              <button type="button" className="btn small" disabled={busy} onClick={() => void run(test)()}>
                Check local STT
              </button>
            </div>
          </>
        )}
      </div>

      {status?.on === true && (
        <>
          <h2 className="set-group">Clean up speech</h2>
          <div className="set-card" data-testid="voice-clean">
            <label className="set-row">
              <span className="set-text">
                <span className="set-label">Remove filler words</span>
                <span className="set-hint">Cuts uh, um, hmm and اممم from what you say.</span>
              </span>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                data-testid="voice-clean-fillers"
                checked={status.clean.fillers}
                onChange={(e) => saveClean({ fillers: e.target.checked })}
              />
            </label>
            <label className="set-row">
              <span className="set-text">
                <span className="set-label">Fix mistakes with AI</span>
                <span className="set-hint">
                  {isLocalStt
                    ? `Local Ollama (${status.local.ollamaModel}) tidies fillers and self-corrections.`
                    : 'Claude Haiku tidies each clip via OpenRouter with zero data retention.'}
                </span>
              </span>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                data-testid="voice-clean-rewrite"
                checked={status.clean.rewrite}
                onChange={(e) => saveClean({ rewrite: e.target.checked })}
              />
            </label>
            {isLocalStt && status.clean.rewrite && (
              <label className="set-row">
                <span className="set-text">
                  <span className="set-label">Ollama cleanup model</span>
                  <span className="set-hint">Fast small model recommended (e.g. qwen3:4b).</span>
                </span>
                <select
                  className="field"
                  value={status.local.ollamaModel}
                  onChange={(e) => saveLocal({ ollamaModel: e.target.value })}
                >
                  {mergedOllama.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        </>
      )}

      {status?.on === true && talk && aliases && (
        <>
          <h2 className="set-group">One-shot voice requests &amp; spoken names</h2>
          <div className="set-card" data-testid="voice-talk">
            <label className="set-row">
              <span className="set-text">
                <span className="set-label">Talk to your agents</span>
                <span className="set-hint">
                  {talk.enabled
                    ? 'On: the mic in the top bar and the desk shortcut take a spoken request and open the chat.'
                    : 'Off: the talk button is hidden.'}
                </span>
              </span>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                data-testid="voice-talk-enabled"
                checked={talk.enabled}
                onChange={(e) => saveTalk({ enabled: e.target.checked })}
              />
            </label>
            <label className="set-row">
              <span className="set-text">
                <span className="set-label">Default agent</span>
                <span className="set-hint">Answers when you don't name one.</span>
              </span>
              <SearchSelect
                className="field"
                data-testid="voice-talk-agent"
                value={talk.defaultAgent ?? ''}
                onChange={(v) => saveTalk({ defaultAgent: v === '' ? null : v })}
              >
                <option value="">Ask me which</option>
                {talk.defaultAgent !== null && !usable.some((a) => a.name === talk.defaultAgent) && (
                  <option value={talk.defaultAgent}>{displayName(talk.defaultAgent)} (unavailable)</option>
                )}
                {usable.map((a) => (
                  <option key={a.name} value={a.name}>
                    {displayName(a.name)}
                  </option>
                ))}
              </SearchSelect>
            </label>
          </div>

          <h2 className="set-group">Spoken names</h2>
          <p className="set-hint set-intro">Other ways to say an agent's name, such as its name in Arabic letters.</p>
          <div className="set-card" data-testid="voice-aliases">
            {aliasAgents(agents, aliases).map((name) => {
              const list = aliases[name] ?? []
              return (
                <div key={name} className="set-block" data-testid={`voice-alias-${name}`}>
                  <span className="set-label">{displayName(name)}</span>
                  {list.map((phrase, i) => (
                    <div key={i} className="set-key">
                      <input
                        className="field"
                        aria-label={`Spoken name ${i + 1} for ${displayName(name)}`}
                        maxLength={TALK_PHRASE_MAX}
                        spellCheck={false}
                        value={phrase}
                        onChange={(e) => setAliases(setPhrase(aliases, name, i, e.target.value))}
                        onBlur={() => commitAliases(aliases)}
                      />
                      <button
                        type="button"
                        className="btn small"
                        aria-label={`Remove spoken name ${i + 1} for ${displayName(name)}`}
                        onClick={() => {
                          const next = removePhrase(aliases, name, i)
                          setAliases(next)
                          commitAliases(next)
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                  {list.length < TALK_PHRASES_MAX && (
                    <div className="set-actions">
                      <button type="button" className="btn small" onClick={() => setAliases(addPhrase(aliases, name))}>
                        Add a spoken name
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
            {usable.length === 0 && <p className="set-block set-hint">There are no agents voice can talk to yet.</p>}
          </div>
        </>
      )}

      {status?.keySaved === true && (
        <>
          <h2 className="set-group">Read replies aloud</h2>
          <p className="set-hint set-intro">
            Read aloud in an agent reply's More menu reads it with an ElevenLabs voice through OpenRouter, with the same key. Code blocks
            are skipped; a reply is cut at 5,000 characters. Billed per character, so a reply played again is kept in memory, not fetched
            again.
          </p>
          <div className="set-card" data-testid="voice-speech">
            <label className="set-row">
              <span className="set-text">
                <span className="set-label">Read aloud on replies</span>
                <span className="set-hint">{status.speech.enabled ? 'On.' : 'Off: Read aloud is not in the menu.'}</span>
              </span>
              <input
                type="checkbox"
                role="switch"
                className="switch"
                data-testid="voice-speech-enabled"
                checked={status.speech.enabled}
                onChange={(e) => saveSpeech({ enabled: e.target.checked })}
              />
            </label>
            {status.speech.enabled && (
              <>
                <label className="set-row">
                  <span className="set-text">
                    <span className="set-label">Voice</span>
                    <span className="set-hint">ElevenLabs' preset voices. Arabic and other languages are read in the same voice.</span>
                  </span>
                  <SearchSelect
                    className="field"
                    data-testid="voice-speech-voice"
                    value={status.speech.voice}
                    onChange={(v) => saveSpeech({ voice: v as VoiceSpeech['voice'] })}
                  >
                    {SPEECH_VOICES.map((v) => (
                      <option key={v} value={v}>
                        {voiceName(v)}
                      </option>
                    ))}
                  </SearchSelect>
                </label>
                <label className="set-row">
                  <span className="set-text">
                    <span className="set-label">Model</span>
                    <span className="set-hint">{MODEL_COPY[status.speech.model]}</span>
                  </span>
                  <SearchSelect
                    className="field"
                    data-testid="voice-speech-model"
                    value={status.speech.model}
                    onChange={(v) => saveSpeech({ model: v as SpeechModel })}
                  >
                    {SPEECH_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {MODEL_COPY[m].split(':')[0]}
                      </option>
                    ))}
                  </SearchSelect>
                </label>
                <label className="set-row">
                  <span className="set-text">
                    <span className="set-label">Speed</span>
                  </span>
                  <SearchSelect
                    className="field"
                    data-testid="voice-speech-speed"
                    value={String(status.speech.speed)}
                    onChange={(v) => saveSpeech({ speed: Number(v) })}
                  >
                    {SPEECH_SPEEDS.map((v) => (
                      <option key={v} value={String(v)}>
                        {v === 1 ? 'Normal' : `${v}×`}
                      </option>
                    ))}
                  </SearchSelect>
                </label>
                <div className="set-row">
                  <span className="set-text">
                    <span className="set-label">Preview</span>
                    <span className="set-hint">Plays a short sample in the chosen voice.</span>
                  </span>
                  <SpeakButton id={`${PREVIEW_ID}:${status.speech.voice}`} text={PREVIEW_TEXT} />
                </div>
              </>
            )}
          </div>
        </>
      )}

      {!isLocalStt && (
        <>
          <h2 className="set-group">OpenRouter API key</h2>
          <div className="set-card">
            <div className="set-block">
              <p className="set-hint" data-testid="voice-key-state">
                {status === null ? '…' : status.keySaved ? 'Key saved' : 'No key saved.'}
              </p>
              <form
                className="set-key"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (key.trim()) void saveKey()
                }}
              >
                <input
                  type="password"
                  className="field"
                  data-testid="voice-key"
                  aria-label="OpenRouter API key"
                  placeholder={status?.keySaved ? 'Paste a new key to replace it' : 'sk-or-…'}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={VOICE_KEY_MAX}
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                />
                <button type="submit" className="btn primary" data-testid="voice-key-save" disabled={busy || !key.trim()}>
                  Save
                </button>
              </form>
              {status?.keySaved && (
                <div className="set-actions">
                  <button type="button" className="btn small" data-testid="voice-key-test" disabled={busy} onClick={() => void run(test)()}>
                    Check key
                  </button>
                  <button type="button" className="btn small" data-testid="voice-key-remove" disabled={busy} onClick={() => void removeKey()}>
                    Remove key
                  </button>
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {note && (
        <p className={note.ok ? 'set-note' : 'set-note bad'} role="status" data-testid="voice-note">
          {note.text}
        </p>
      )}
    </div>
  )
}

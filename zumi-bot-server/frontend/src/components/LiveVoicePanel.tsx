import { useEffect, useRef, useState } from 'react'
import { ENGINE_LABEL } from '@zumibot/shared/engine'
import {
  DEFAULT_LIVE_VOICE_SETTINGS,
  type LiveVoiceMode,
  type LiveVoiceSettings,
  type LiveVoiceState
} from '@zumibot/shared/liveVoice'
import { api } from '../api'

const WIDTH_KEY = 'zumibot.liveVoice.panelWidth'
const MIN_WIDTH = 260
const MAX_WIDTH = 720
const DEFAULT_WIDTH = 360

function loadWidth(): number {
  try {
    const raw = Number(localStorage.getItem(WIDTH_KEY))
    if (Number.isFinite(raw) && raw >= MIN_WIDTH && raw <= MAX_WIDTH) return raw
  } catch {
    // ignore storage errors
  }
  return DEFAULT_WIDTH
}

export const PHASE_LABEL: Record<LiveVoiceState['phase'], string> = {
  off: 'Off',
  starting: 'Starting…',
  standby: 'Standby',
  listening: 'Listening',
  thinking: 'Thinking…',
  speaking: 'Speaking',
  error: 'Error'
}

function brainBadgeLabel(s: LiveVoiceSettings): string {
  if (s.pipeline === 'gemini-live') return `Gemini Live · ${s.geminiVoice}`
  const engine = ENGINE_LABEL[s.brainEngine] ?? s.brainEngine
  return s.brainModel.trim() ? `${engine} · ${s.brainModel.trim()}` : engine
}

interface BodyProps {
  state: LiveVoiceState
  onState: (s: LiveVoiceState) => void
  onOpenChat: (chatId: string) => void
  compact?: boolean
}

/** Shared interactive Live Voice controls used in both the main-window side panel and the Dynamic Island popup. */
export function LiveVoiceBody({ state, onState, onOpenChat, compact = false }: BodyProps) {
  const [busy, setBusy] = useState(false)
  const [cfg, setCfg] = useState<LiveVoiceSettings>(DEFAULT_LIVE_VOICE_SETTINGS)
  const effectiveLabel = state.muted && state.running ? 'Muted' : PHASE_LABEL[state.phase]

  useEffect(() => {
    void api.liveVoice.getSettings().then(setCfg, () => {})
  }, [state.running])

  const toggleRun = async () => {
    if (busy) return
    setBusy(true)
    try {
      const next = state.running ? await api.liveVoice.stop() : await api.liveVoice.start()
      onState(next)
    } finally {
      setBusy(false)
    }
  }

  const toggleMute = async () => {
    onState(await api.liveVoice.setMuted(!state.muted))
  }

  const toggleVoiceMute = async () => {
    onState(await api.liveVoice.setVoiceMuted(!state.voiceMuted))
  }

  const switchMode = async (mode: LiveVoiceMode) => {
    if (state.mode === mode) return
    onState(await api.liveVoice.setMode(mode))
  }

  const startNewChat = async () => {
    if (!state.running) return
    onState(await api.liveVoice.newChat())
  }

  return (
    <div className={`lv-body${compact ? ' compact' : ''}`}>
      <div className="lv-orb-wrap">
        <button
          type="button"
          className={`lv-orb phase-${state.muted && state.running ? 'muted' : state.phase}`}
          onClick={() => void toggleRun()}
          disabled={busy}
          aria-label={state.running ? 'Stop live voice' : 'Start live voice'}
          data-tip={state.running ? 'Click to stop' : 'Click to start'}
        >
          <span className="lv-orb-ring" />
          <span className="lv-orb-core" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--fg)' }}>
            <svg
              className="lv-wave-svg"
              width={compact ? 18 : 24}
              height={compact ? 18 : 24}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <line className="lv-bar lv-bar-1" x1="4" y1="10" x2="4" y2="14" />
              <line className="lv-bar lv-bar-2" x1="8" y1="7" x2="8" y2="17" />
              <line className="lv-bar lv-bar-3" x1="12" y1="4" x2="12" y2="20" />
              <line className="lv-bar lv-bar-4" x1="16" y1="7" x2="16" y2="17" />
              <line className="lv-bar lv-bar-5" x1="20" y1="10" x2="20" y2="14" />
            </svg>
          </span>
        </button>
        <div className="lv-phase">{effectiveLabel}</div>
        <div className="set-pill muted">{brainBadgeLabel(cfg)}</div>
        {state.lastError && <div className="lv-error">{state.lastError}</div>}
      </div>

      <div className="lv-controls">
        <button
          type="button"
          className={`btn small${state.muted ? ' primary' : ''}`}
          onClick={() => void toggleMute()}
          data-tip="Mute/unmute microphone (persisted)"
        >
          {state.muted ? 'Mic muted' : 'Mic'}
        </button>
        <button
          type="button"
          className={`btn small${state.voiceMuted ? ' primary' : ''}`}
          onClick={() => void toggleVoiceMute()}
          data-tip="Mute/unmute spoken replies while keeping text answers (persisted)"
        >
          {state.voiceMuted ? 'Voice muted' : 'Voice'}
        </button>
        <div className="lv-seg" role="group" aria-label="Listening mode">
          <button
            type="button"
            className={`lv-seg-btn${state.mode === 'live' ? ' active' : ''}`}
            onClick={() => void switchMode('live')}
          >
            Live
          </button>
          <button
            type="button"
            className={`lv-seg-btn${state.mode === 'wake' ? ' active' : ''}`}
            onClick={() => void switchMode('wake')}
          >
            Wake
          </button>
        </div>
        <button
          type="button"
          className="btn small"
          disabled={!state.running}
          onClick={() => void startNewChat()}
          data-tip="Start fresh voice chat"
        >
          New
        </button>
      </div>

      <div className="lv-transcript">
        {state.lastHeard && (
          <div className="lv-bubble lv-user">
            <span className="lv-who">You</span>
            <p>{state.lastHeard}</p>
          </div>
        )}
        {state.lastReply && (
          <div className="lv-bubble lv-assistant">
            <span className="lv-who">Voice Assistant</span>
            <p>{state.lastReply}</p>
          </div>
        )}
        {!state.lastHeard && !state.lastReply && (
          <p className="lv-empty">
            {state.running ? 'Speak anytime — replies stream aloud and appear here.' : 'Click the orb to start a spoken voice session.'}
          </p>
        )}
      </div>

      {state.chatId && (
        <div className="lv-footer">
          <button type="button" className="btn small" onClick={() => onOpenChat(state.chatId!)}>
            Open chat ↗
          </button>
        </div>
      )}
    </div>
  )
}

interface PanelProps {
  state: LiveVoiceState
  onState: (s: LiveVoiceState) => void
  onOpenChat: (chatId: string) => void
  onClose: () => void
}

/** Resizable right-hand Live Voice side panel in the main ZumiBot window (keeps existing chat/left panels intact). */
export function LiveVoicePanel({ state, onState, onOpenChat, onClose }: PanelProps) {
  const [width, setWidth] = useState<number>(loadWidth)
  const [dragging, setDragging] = useState(false)
  const widthRef = useRef(width)
  widthRef.current = width

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    const startX = e.clientX
    const startW = widthRef.current
    setDragging(true)
    const onMove = (ev: PointerEvent) => {
      const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startW + (startX - ev.clientX)))
      setWidth(next)
    }
    const onUp = () => {
      setDragging(false)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      try {
        localStorage.setItem(WIDTH_KEY, String(Math.round(widthRef.current)))
      } catch {
        // ignore
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <aside className={`lv-panel${dragging ? ' dragging' : ''}`} style={{ width }} data-testid="live-voice-panel">
      <div className="lv-resize-handle" onPointerDown={startResize} role="separator" aria-orientation="vertical" />
      <header className="lv-head">
        <span className="lv-title">Voice Assistant</span>
        <button type="button" className="head-btn" aria-label="Close Live Voice panel" onClick={onClose}>
          ×
        </button>
      </header>
      <LiveVoiceBody state={state} onState={onState} onOpenChat={onOpenChat} />
    </aside>
  )
}

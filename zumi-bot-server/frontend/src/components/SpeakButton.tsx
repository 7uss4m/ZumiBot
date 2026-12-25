import { useEffect } from 'react'
import { phaseFor, SPEECH_ERROR_COPY } from '../state/speech'
import { pressSpeak, stopIfSpeaking, usePlayer, useSpeechSettings } from '../useSpeech'
import { SpeakerIcon, StopIcon } from './MessageIcons'

const LABEL = { idle: 'Read aloud', loading: 'Loading audio… (click to cancel)', playing: 'Stop reading' } as const

/**
 * Read this reply aloud (Settings › Voice › Read replies aloud). Hidden while that is off. `onActiveChange` keeps the
 * toolbar shown while the reply loads or plays, so Stop stays in reach.
 */
export function SpeakButton({
  id,
  text,
  chatId,
  onActiveChange
}: {
  id: string
  text: string
  chatId?: string
  onActiveChange?: (active: boolean) => void
}) {
  const settings = useSpeechSettings()
  const player = usePlayer()
  const phase = phaseFor(player, id)
  const active = phase === 'loading' || phase === 'playing'
  useEffect(() => {
    onActiveChange?.(active)
  }, [active, onActiveChange])
  // Leaving the chat or Settings stops its reply: no button would be left to stop it.
  useEffect(() => () => stopIfSpeaking(id), [id])
  if (!settings) return null
  const label = phase === 'error' && player.phase === 'error' ? SPEECH_ERROR_COPY[player.error] : LABEL[phase === 'error' ? 'idle' : phase]
  return (
    <button
      type="button"
      className={active ? 'msg-action active speak-btn' : 'msg-action speak-btn'}
      data-testid="speak-button"
      data-phase={phase}
      aria-label={label}
      aria-pressed={active}
      data-tip={label}
      onClick={() => pressSpeak(id, text, settings, chatId)}
    >
      {active ? <StopIcon /> : <SpeakerIcon />}
    </button>
  )
}

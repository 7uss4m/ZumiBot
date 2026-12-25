import {
  VOICE_KEY_MAX,
  VOICE_PROVIDERS,
  parseCleanPatch,
  parseLocalPatch,
  parseSpeechPatch,
  parseTalkPatch,
  type VoiceProvider
} from '@zumibot/shared/voice'
import type { VoicePatch } from '../../core/voice/voiceStore'
import { bool } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type VoiceHandlerDeps = Pick<HandlerDeps, 'voice' | 'voiceChanged'>

// Same rules as jevKey; the store is a dumb holder, so the limits live here. Errors never quote the key.
function voiceKey(v: unknown): string | null {
  if (v === null) return null
  if (typeof v !== 'string') throw new TypeError('key must be a string or null')
  const key = v.trim()
  if (!key) throw new TypeError('key must not be empty')
  if (key.length > VOICE_KEY_MAX || /\s/.test(key)) throw new TypeError('That does not look like an OpenRouter key')
  return key
}

function voicePatch(v: unknown): VoicePatch {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new TypeError('patch must be an object')
  const out: VoicePatch = {}
  for (const [k, x] of Object.entries(v)) {
    if (k === 'enabled') out.enabled = bool(x, k)
    else if (k === 'provider') {
      if (typeof x !== 'string' || !(VOICE_PROVIDERS as readonly string[]).includes(x)) throw new TypeError('bad voice provider')
      out.provider = x as VoiceProvider
    } else if (k === 'key') out.key = voiceKey(x)
    else if (k === 'local') {
      const local = parseLocalPatch(x)
      if (!local) throw new TypeError('bad local voice settings')
      out.local = local
    } else if (k === 'talk') {
      const talk = parseTalkPatch(x)
      if (!talk) throw new TypeError('bad talk settings')
      out.talk = talk
    } else if (k === 'clean') {
      const clean = parseCleanPatch(x)
      if (!clean) throw new TypeError('bad clean settings')
      out.clean = clean
    } else if (k === 'speech') {
      const speech = parseSpeechPatch(x)
      if (!speech) throw new TypeError('bad speech settings')
      out.speech = speech
    } else throw new TypeError(`${k} is not a voice setting`)
  }
  return out
}

/** The voice:* RPC methods: voice input and voice talk settings. */
export function createVoiceHandlers(d: VoiceHandlerDeps): AreaHandlers {
  return {
    'voice:status': async () => d.voice.store.status(),
    'voice:set': async (patch) => {
      const status = await d.voice.store.set(voicePatch(patch))
      d.voiceChanged(status)
      return status
    },
    'voice:check': async () => d.voice.check()
  }
}

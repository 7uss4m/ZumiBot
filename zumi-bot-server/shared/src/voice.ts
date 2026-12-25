/** auto lets the model detect the language; en and ar pin it. VOICE_LANGS is the order the composer's toggle cycles. */
export type VoiceLang = 'auto' | 'en' | 'ar'
export const VOICE_LANGS: readonly VoiceLang[] = ['auto', 'en', 'ar']

/**
 * Voice conversations. defaultAgent answers when the person names none (null = ask which). aliases are spoken names per
 * agent file name: Arabic speech may spell an English agent name in Arabic script, so the file name alone would never match.
 */
export interface VoiceTalk {
  enabled: boolean
  defaultAgent: string | null
  aliases: Record<string, string[]>
}
export const DEFAULT_TALK: VoiceTalk = { enabled: true, defaultAgent: 'work-assistant', aliases: {} }

/**
 * Cleaning a transcript, both off by default. fillers cuts hums ("uh", "um", "اممم") on the server; rewrite has a small
 * model tidy the text (false starts, self-corrections) and implies the filler cut.
 */
export interface VoiceClean {
  fillers: boolean
  rewrite: boolean
}
export const DEFAULT_CLEAN: VoiceClean = { fillers: false, rewrite: false }
/** Per clip: light never rewrites, it only cuts hums. The page sends full today (absent means full too). */
export type VoiceCleanMode = 'full' | 'light'
export const VOICE_CLEAN_MODES: readonly VoiceCleanMode[] = ['full', 'light']
export const VOICE_CLEAN_HEADER = 'X-ZumiBot-Voice-Clean'

/** Speech-to-text & AI cleanup backend: paid OpenRouter or 100% local (Qwen3-ASR / Canary + Ollama). */
export type VoiceProvider = 'openrouter' | 'local'
export const VOICE_PROVIDERS: readonly VoiceProvider[] = ['openrouter', 'local']

export type LocalSttModel = 'qwen3-0.6b' | 'canary-180m'
export const LOCAL_STT_MODELS: readonly LocalSttModel[] = ['qwen3-0.6b', 'canary-180m']

export interface VoiceLocal {
  sttModel: LocalSttModel
  ollamaUrl: string
  ollamaModel: string
  sttPrompt: string
}
export const DEFAULT_LOCAL: VoiceLocal = {
  sttModel: 'qwen3-0.6b',
  ollamaUrl: 'http://127.0.0.1:11434',
  ollamaModel: 'qwen3:4b',
  sttPrompt: 'VS Code, Claude Code, GitHub, Slack, ZumiBot'
}

/** The key itself never leaves the server: the UI learns only whether one is saved. on = enabled and (local or key saved); talkOn = on and talk enabled. */
export interface VoiceStatus {
  on: boolean
  enabled: boolean
  provider: VoiceProvider
  keySaved: boolean
  local: VoiceLocal
  talk: VoiceTalk
  talkOn: boolean
  clean: VoiceClean
  speech: VoiceSpeech
  speechOn: boolean
}
export type VoiceCheck = { ok: true } | { ok: false; reason: 'invalid' | 'unreachable' | 'nokey' | 'local-missing' }
export type VoiceRouteError = 'bad-request' | 'too-large' | 'bad-type' | 'busy' | 'off' | 'upstream' | 'timeout'

export type VoiceFormat = 'webm' | 'ogg' | 'm4a' | 'wav'
/** The content types the route accepts (codec parameters are dropped before the lookup). */
export const VOICE_TYPES: Record<string, VoiceFormat> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/wav': 'wav'
}

export const VOICE_LANG_HEADER = 'X-ZumiBot-Voice-Lang'
/** `1` makes the route check the raw transcript for "Hey Zumi" before any cleanup; absent means no check. */
export const VOICE_WAKE_HEADER = 'X-ZumiBot-Voice-Wake'
/** The chat a clip is for, or VOICE_NO_CHAT: a private chat's words never go to the hosted service, so a clip that does not say is refused. */
export const VOICE_CHAT_HEADER = 'X-ZumiBot-Voice-Chat'
export const VOICE_NO_CHAT = 'none'
export const VOICE_ROUTE = '/api/voice/transcribe'

export const VOICE_MAX_BYTES = 8 * 1024 * 1024
export const VOICE_MAX_MS = 300_000
/** A shorter clip is a mis-tap: never uploaded. */
export const VOICE_MIN_MS = 600
export const VOICE_KEY_MAX = 512

export const voiceOn = (s: Pick<VoiceStatus, 'enabled' | 'keySaved'> & { provider?: VoiceProvider }): boolean =>
  s.enabled && (s.provider === 'local' || s.keySaved)

export const TALK_AGENT_MAX = 100
export const TALK_AGENTS_MAX = 50
export const TALK_PHRASES_MAX = 10
export const TALK_PHRASE_MAX = 60

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const agentName = (s: unknown): s is string => typeof s === 'string' && s !== '' && s.length <= TALK_AGENT_MAX && !CONTROL.test(s)

/** One agent's phrases, trimmed; null when any is empty, too long, has a control character, or there are too many. */
function phrasesOf(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > TALK_PHRASES_MAX) return null
  const out: string[] = []
  for (const x of v) {
    if (typeof x !== 'string') return null
    const t = x.trim()
    if (t === '' || t.length > TALK_PHRASE_MAX || CONTROL.test(t)) return null
    out.push(t)
  }
  return out
}

/** Checks a talk patch from the wire (pure; the handler throws `bad talk settings` on null). Absent fields stay absent. */
export function parseTalkPatch(v: unknown): Partial<VoiceTalk> | null {
  if (!isObj(v)) return null
  const out: Partial<VoiceTalk> = {}
  for (const [k, x] of Object.entries(v)) {
    if (k === 'enabled') {
      if (typeof x !== 'boolean') return null
      out.enabled = x
    } else if (k === 'defaultAgent') {
      if (x !== null && !agentName(x)) return null
      out.defaultAgent = x
    } else if (k === 'aliases') {
      if (!isObj(x)) return null
      const entries = Object.entries(x)
      if (entries.length > TALK_AGENTS_MAX) return null
      const aliases: Record<string, string[]> = {}
      for (const [name, list] of entries) {
        if (!agentName(name) || name === '__proto__') return null // would reshape the object, not name an agent
        const phrases = phrasesOf(list)
        if (!phrases) return null
        aliases[name] = phrases
      }
      out.aliases = aliases
    } else return null
  }
  return out
}

/** Checks a clean patch from the wire (pure; the handler throws `bad clean settings` on null). Absent switches stay absent. */
export function parseCleanPatch(v: unknown): Partial<VoiceClean> | null {
  if (!isObj(v)) return null
  const out: Partial<VoiceClean> = {}
  for (const [k, x] of Object.entries(v)) {
    if ((k !== 'fillers' && k !== 'rewrite') || typeof x !== 'boolean') return null
    out[k] = x
  }
  return out
}

/** Checks a local voice patch from the wire. Absent fields stay absent. */
export function parseLocalPatch(v: unknown): Partial<VoiceLocal> | null {
  if (!isObj(v)) return null
  const out: Partial<VoiceLocal> = {}
  for (const [k, x] of Object.entries(v)) {
    if (k === 'sttModel') {
      if (typeof x !== 'string' || !(LOCAL_STT_MODELS as readonly string[]).includes(x)) return null
      out.sttModel = x as LocalSttModel
    } else if (k === 'ollamaUrl') {
      if (typeof x !== 'string') return null
      const trimmed = x.trim()
      if (!trimmed || trimmed.length > 200 || CONTROL.test(trimmed)) return null
      out.ollamaUrl = trimmed
    } else if (k === 'ollamaModel') {
      if (typeof x !== 'string') return null
      const trimmed = x.trim()
      if (!trimmed || trimmed.length > 100 || CONTROL.test(trimmed)) return null
      out.ollamaModel = trimmed
    } else if (k === 'sttPrompt') {
      if (typeof x !== 'string') return null
      const trimmed = x.trim()
      if (trimmed.length > 400 || CONTROL.test(trimmed)) return null
      out.sttPrompt = trimmed
    } else return null
  }
  return out
}
/**
 * Reading replies aloud: ElevenLabs text to speech through OpenRouter, with the same key as voice input. Separate from
 * `enabled` (the mic), so replies can be played with dictation off. speechOn = a key saved and speech.enabled.
 */
export const SPEECH_VOICES = [
  'george',
  'sarah',
  'adam',
  'alice',
  'bella',
  'bill',
  'brian',
  'callum',
  'charlie',
  'chris',
  'daniel',
  'eric',
  'harry',
  'jessica',
  'laura',
  'liam',
  'lily',
  'matilda',
  'river',
  'roger',
  'will'
] as const
export type SpeechVoice = (typeof SPEECH_VOICES)[number]

/** The OpenRouter ids offered in Settings, cheapest first. Both take the voices above and auto-detect the language. */
export const SPEECH_MODELS = ['elevenlabs/eleven-flash-v2.5', 'elevenlabs/eleven-multilingual-v2'] as const
export type SpeechModel = (typeof SPEECH_MODELS)[number]

/** ElevenLabs takes 0.7 to 1.2. */
export const SPEECH_SPEEDS = [0.8, 0.9, 1, 1.1, 1.2] as const

export interface VoiceSpeech {
  enabled: boolean
  voice: SpeechVoice
  model: SpeechModel
  speed: number
}
export const DEFAULT_SPEECH: VoiceSpeech = { enabled: true, voice: 'george', model: 'elevenlabs/eleven-flash-v2.5', speed: 1 }

export const SPEECH_ROUTE = '/api/voice/speak'
/** Characters billed per play are capped: the page cuts a longer reply (speechText) and the route refuses past this. */
export const SPEECH_MAX_CHARS = 5000
export type SpeechRouteError = 'bad-request' | 'too-large' | 'busy' | 'off' | 'upstream' | 'timeout'

export const isSpeechVoice = (v: unknown): v is SpeechVoice => typeof v === 'string' && (SPEECH_VOICES as readonly string[]).includes(v)
export const isSpeechModel = (v: unknown): v is SpeechModel => typeof v === 'string' && (SPEECH_MODELS as readonly string[]).includes(v)
export const isSpeechSpeed = (v: unknown): v is number => typeof v === 'number' && (SPEECH_SPEEDS as readonly number[]).includes(v)

/** Checks a speech patch from the wire (pure; the handler throws `bad speech settings` on null). Absent fields stay absent. */
export function parseSpeechPatch(v: unknown): Partial<VoiceSpeech> | null {
  if (!isObj(v)) return null
  const out: Partial<VoiceSpeech> = {}
  for (const [k, x] of Object.entries(v)) {
    if (k === 'enabled' && typeof x === 'boolean') out.enabled = x
    else if (k === 'voice' && isSpeechVoice(x)) out.voice = x
    else if (k === 'model' && isSpeechModel(x)) out.model = x
    else if (k === 'speed' && isSpeechSpeed(x)) out.speed = x
    else return null
  }
  return out
}

export const SPEECH_PREVIEW_TEXT = 'Hi, this is how your agents will sound when a reply is read aloud. مرحبا، هكذا ستبدو الردود.'

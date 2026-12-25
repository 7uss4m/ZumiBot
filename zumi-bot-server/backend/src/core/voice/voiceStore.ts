import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_CLEAN,
  DEFAULT_LOCAL,
  DEFAULT_SPEECH,
  isSpeechModel,
  isSpeechSpeed,
  isSpeechVoice,
  DEFAULT_TALK,
  LOCAL_STT_MODELS,
  TALK_AGENT_MAX,
  TALK_AGENTS_MAX,
  TALK_PHRASES_MAX,
  TALK_PHRASE_MAX,
  VOICE_PROVIDERS,
  voiceOn,
  type LocalSttModel,
  type VoiceClean,
  type VoiceLocal,
  type VoiceProvider,
  type VoiceSpeech,
  type VoiceStatus,
  type VoiceTalk
} from '@zumibot/shared/voice'
import { writeFileAtomic } from '../fsutil'

export interface VoicePatch {
  enabled?: boolean
  provider?: VoiceProvider
  key?: string | null
  local?: Partial<VoiceLocal>
  talk?: Partial<VoiceTalk>
  clean?: Partial<VoiceClean>
  speech?: Partial<VoiceSpeech>
}

interface VoiceFile {
  enabled: boolean
  provider: VoiceProvider
  key: string | null
  local: VoiceLocal
  talk: VoiceTalk
  clean: VoiceClean
  speech: VoiceSpeech
}

const defaults = (): VoiceFile => ({
  enabled: true,
  provider: 'openrouter',
  key: null,
  local: { ...DEFAULT_LOCAL },
  talk: { ...DEFAULT_TALK, aliases: {} },
  clean: { ...DEFAULT_CLEAN },
  speech: { ...DEFAULT_SPEECH }
})

function readLocal(raw: unknown): VoiceLocal {
  const t = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  return {
    sttModel:
      typeof t.sttModel === 'string' && (LOCAL_STT_MODELS as readonly string[]).includes(t.sttModel)
        ? (t.sttModel as LocalSttModel)
        : DEFAULT_LOCAL.sttModel,
    ollamaUrl: typeof t.ollamaUrl === 'string' && t.ollamaUrl.trim() ? t.ollamaUrl.trim() : DEFAULT_LOCAL.ollamaUrl,
    ollamaModel: typeof t.ollamaModel === 'string' && t.ollamaModel.trim() ? t.ollamaModel.trim() : DEFAULT_LOCAL.ollamaModel,
    sttPrompt: typeof t.sttPrompt === 'string' ? t.sttPrompt.trim() : DEFAULT_LOCAL.sttPrompt
  }
}

/** Field by field, so one bad value costs only itself (a hand-edited or older file never loses the rest). */
function readTalk(raw: unknown): VoiceTalk {
  const out: VoiceTalk = { ...DEFAULT_TALK, aliases: {} }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out
  const t = raw as Record<string, unknown>
  if (typeof t.enabled === 'boolean') out.enabled = t.enabled
  if (t.defaultAgent === null) out.defaultAgent = null
  else if (typeof t.defaultAgent === 'string' && t.defaultAgent !== '' && t.defaultAgent.length <= TALK_AGENT_MAX)
    out.defaultAgent = t.defaultAgent
  if (typeof t.aliases === 'object' && t.aliases !== null && !Array.isArray(t.aliases)) {
    for (const [name, list] of Object.entries(t.aliases).slice(0, TALK_AGENTS_MAX)) {
      if (name === '__proto__' || name === '' || name.length > TALK_AGENT_MAX || !Array.isArray(list)) continue
      const phrases = list
        .filter((p): p is string => typeof p === 'string')
        .map((p) => p.trim())
        .filter((p) => p !== '' && p.length <= TALK_PHRASE_MAX)
        .slice(0, TALK_PHRASES_MAX)
      if (phrases.length > 0) out.aliases[name] = phrases
    }
  }
  return out
}

/** Field by field, like talk: a file from before the switches reads as both off. */
function readClean(raw: unknown): VoiceClean {
  const t = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  return {
    fillers: typeof t.fillers === 'boolean' ? t.fillers : DEFAULT_CLEAN.fillers,
    rewrite: typeof t.rewrite === 'boolean' ? t.rewrite : DEFAULT_CLEAN.rewrite
  }
}

/** Field by field too: a file from before reading aloud, or a voice since dropped from the list, reads as the default for that field. */
function readSpeech(raw: unknown): VoiceSpeech {
  const t = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  return {
    enabled: typeof t.enabled === 'boolean' ? t.enabled : DEFAULT_SPEECH.enabled,
    voice: isSpeechVoice(t.voice) ? t.voice : DEFAULT_SPEECH.voice,
    model: isSpeechModel(t.model) ? t.model : DEFAULT_SPEECH.model,
    speed: isSpeechSpeed(t.speed) ? t.speed : DEFAULT_SPEECH.speed
  }
}

/** voice.json: the OpenRouter key for dictation and reading aloud, and their settings. It holds a secret, so it is written 0600. */
export class VoiceStore {
  private readonly file: string
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly dataDir: string) {
    this.file = join(dataDir, 'voice.json')
  }

  private run<T>(op: () => Promise<T>): Promise<T> {
    const next = this.queue.then(op, op)
    this.queue = next.catch(() => undefined)
    return next
  }

  // Read on every use: tiny, and a switch flipped in one tab applies to the very next clip.
  private async read(): Promise<VoiceFile> {
    try {
      const raw = JSON.parse(await fs.readFile(this.file, 'utf8')) as Partial<VoiceFile>
      return {
        enabled: typeof raw.enabled === 'boolean' ? raw.enabled : defaults().enabled,
        provider:
          typeof raw.provider === 'string' && (VOICE_PROVIDERS as readonly string[]).includes(raw.provider)
            ? (raw.provider as VoiceProvider)
            : defaults().provider,
        key: typeof raw.key === 'string' && raw.key !== '' ? raw.key : null,
        local: readLocal(raw.local),
        talk: readTalk(raw.talk),
        clean: readClean(raw.clean),
        speech: readSpeech(raw.speech)
      }
    } catch {
      return defaults()
    }
  }

  private async write(f: VoiceFile): Promise<void> {
    await fs.mkdir(this.dataDir, { recursive: true })
    await writeFileAtomic(this.file, JSON.stringify(f, null, 2), 0o600)
  }

  private static status({ enabled, provider, key, local, talk, clean, speech }: VoiceFile): VoiceStatus {
    const keySaved = key !== null
    const on = voiceOn({ enabled, provider, keySaved })
    return { on, enabled, provider, keySaved, local, talk, talkOn: on && talk.enabled, clean, speech, speechOn: keySaved && speech.enabled }
  }

  status(): Promise<VoiceStatus> {
    return this.run(async () => VoiceStore.status(await this.read()))
  }

  provider(): Promise<VoiceProvider> {
    return this.run(async () => (await this.read()).provider)
  }

  local(): Promise<VoiceLocal> {
    return this.run(async () => (await this.read()).local)
  }

  key(): Promise<string | null> {
    return this.run(async () => (await this.read()).key)
  }

  /** Read per clip, so a switch flipped in one tab applies to the very next one. */
  clean(): Promise<VoiceClean> {
    return this.run(async () => (await this.read()).clean)
  }

  /** The reading-aloud settings, or null when it is off (no key, or switched off). Read per play, like clean(). */
  speech(): Promise<VoiceSpeech | null> {
    return this.run(async () => {
      const f = await this.read()
      return f.key !== null && f.speech.enabled ? f.speech : null
    })
  }

  /**
   * An agent rename follows into the talk settings: the default agent and the alias key (aliases of a name that already
   * has some are merged, no duplicates, the key keeping its place). Answers the new status, or null when nothing named it.
   */
  renameAgent(from: string, to: string): Promise<VoiceStatus | null> {
    return this.run(async () => {
      const cur = await this.read()
      const hasAlias = Object.hasOwn(cur.talk.aliases, from)
      if (cur.talk.defaultAgent !== from && !hasAlias) return null
      const aliases: Record<string, string[]> = {}
      for (const [name, list] of Object.entries(cur.talk.aliases)) {
        const key = name === from ? to : name
        aliases[key] = [...new Set([...(aliases[key] ?? []), ...list])].slice(0, TALK_PHRASES_MAX)
      }
      const next: VoiceFile = {
        ...cur,
        talk: { ...cur.talk, defaultAgent: cur.talk.defaultAgent === from ? to : cur.talk.defaultAgent, aliases }
      }
      await this.write(next)
      return VoiceStore.status(next)
    })
  }

  /** A talk patch changes only the fields it names (the patch was checked by parseTalkPatch). */
  set(patch: VoicePatch): Promise<VoiceStatus> {
    return this.run(async () => {
      const cur = await this.read()
      const next: VoiceFile = {
        enabled: patch.enabled ?? cur.enabled,
        provider: patch.provider ?? cur.provider,
        key: patch.key === undefined ? cur.key : patch.key,
        local: { ...cur.local, ...patch.local },
        talk: { ...cur.talk, ...patch.talk },
        clean: { ...cur.clean, ...patch.clean },
        speech: { ...cur.speech, ...patch.speech }
      }
      await this.write(next)
      return VoiceStore.status(next)
    })
  }
}

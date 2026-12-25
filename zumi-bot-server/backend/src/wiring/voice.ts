import { createCleaner, type Cleaner } from '../core/voice/cleaner'
import { createLocalCleaner, createLocalTranscriber } from '../core/voice/localVoice'
import { createSpeaker } from '../core/voice/speaker'
import { createTranscriber, testVoiceOrigin, type Transcriber } from '../core/voice/transcriber'
import { VoiceStore } from '../core/voice/voiceStore'
import { devEnv } from '../devEnv'
import type { WiringContext } from './context'

/** Voice input and reading aloud: the key's store, speech to text (OpenRouter or Local), the clean-up pass and text to speech (docs/architecture/voice-input.md). */
export function wireVoice(ctx: Pick<WiringContext, 'dataDir'>) {
  const voiceStore = new VoiceStore(ctx.dataDir)
  const openrouterTranscriber = createTranscriber({
    key: () => voiceStore.key(),
    origin: testVoiceOrigin(devEnv('ZUMIBOT_TEST_VOICE_URL')) ?? undefined,
    log: (l) => console.error(l)
  })
  const localTranscriber = createLocalTranscriber({
    local: () => voiceStore.local(),
    log: (l) => console.error(l)
  })
  const openrouterCleaner = createCleaner({
    key: () => voiceStore.key(),
    origin: testVoiceOrigin(devEnv('ZUMIBOT_TEST_VOICE_URL')) ?? undefined,
    log: (l) => console.error(l)
  })
  const localCleaner = createLocalCleaner({
    local: () => voiceStore.local(),
    log: (l) => console.error(l)
  })

  const transcriber: Transcriber = {
    transcribe: async (audio, format, lang, signal) =>
      (await voiceStore.provider()) === 'local'
        ? localTranscriber.transcribe(audio, format, lang, signal)
        : openrouterTranscriber.transcribe(audio, format, lang, signal),
    check: async () => ((await voiceStore.provider()) === 'local' ? localTranscriber.check() : openrouterTranscriber.check())
  }

  const cleaner: Cleaner = {
    rewrite: async (text, signal) =>
      (await voiceStore.provider()) === 'local' ? localCleaner.rewrite(text, signal) : openrouterCleaner.rewrite(text, signal)
  }

  const speaker = createSpeaker({
    key: () => voiceStore.key(),
    origin: testVoiceOrigin(devEnv('ZUMIBOT_TEST_VOICE_URL')) ?? undefined,
    log: (l) => console.error(l)
  })
  return { voiceStore, transcriber, cleaner, speaker }
}

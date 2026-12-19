import { createCleaner } from '../core/voice/cleaner'
import { createSpeaker } from '../core/voice/speaker'
import { createTranscriber, testVoiceOrigin } from '../core/voice/transcriber'
import { VoiceStore } from '../core/voice/voiceStore'
import { devEnv } from '../devEnv'
import type { WiringContext } from './context'

/** Voice input and reading aloud: the key's store, speech to text, the clean-up pass and text to speech (docs/architecture/voice-input.md). */
export function wireVoice(ctx: Pick<WiringContext, 'dataDir'>) {
  const voiceStore = new VoiceStore(ctx.dataDir)
  const transcriber = createTranscriber({
    key: () => voiceStore.key(),
    origin: testVoiceOrigin(devEnv('ZUMIBOT_TEST_VOICE_URL')) ?? undefined,
    log: (l) => console.error(l)
  })
  const cleaner = createCleaner({
    key: () => voiceStore.key(),
    origin: testVoiceOrigin(devEnv('ZUMIBOT_TEST_VOICE_URL')) ?? undefined,
    log: (l) => console.error(l)
  })
  const speaker = createSpeaker({
    key: () => voiceStore.key(),
    origin: testVoiceOrigin(devEnv('ZUMIBOT_TEST_VOICE_URL')) ?? undefined,
    log: (l) => console.error(l)
  })
  return { voiceStore, transcriber, cleaner, speaker }
}

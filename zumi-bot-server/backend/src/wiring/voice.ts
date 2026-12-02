import { createCleaner } from '../core/voice/cleaner'
import { createTranscriber, testVoiceOrigin } from '../core/voice/transcriber'
import { VoiceStore } from '../core/voice/voiceStore'
import { devEnv } from '../devEnv'
import type { WiringContext } from './context'

/** Voice input: the key's store, speech to text, and the clean-up pass (docs/architecture/voice-input.md). */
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
  return { voiceStore, transcriber, cleaner }
}

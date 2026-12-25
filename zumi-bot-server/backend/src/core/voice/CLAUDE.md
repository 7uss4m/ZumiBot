# voice — docs

Before changing code here, read `docs/architecture/voice-input.md` and `docs/architecture/voice-conversations.md` (repo-root paths). `transcriber.ts`, `cleaner.ts` and `voiceStore.ts` are voice input; `voiceTitle.ts` is voice requests (the title of the chat one makes); `speaker.ts` is Read aloud (text to speech for a reply's play button, see voice-input.md). Voice requests do not speak by themselves: there is no spoken reply, summary or forced-card code here.

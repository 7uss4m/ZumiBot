# Wake word test clips

`hey-zumi.wav` and `look-alike.wav` feed the spotter test (`tests/wakeSpotter.test.ts`) and the wake e2e
(`e2e/wake.e2e.mjs`, as Chromium's fake mic). Both are synthetic speech, no real person's voice.

- **Voice:** Piper `en_US-ljspeech-medium` (the `vits-piper-en_US-ljspeech-medium` model from the k2-fsa sherpa-onnx
  `tts-models` release), trained from scratch on the [LJ Speech dataset](https://keithito.com/LJ-Speech-Dataset/),
  which is in the public domain. Chosen so the clips carry no third-party license terms.
- **How:** sherpa-onnx `createOfflineTts(...).generateWithConfig(text, { sid: 0, speed: 1, phonemeCodepoints })`
  (sherpa-onnx 2.x needs phonemes for Piper voices), resampled from 22.05 kHz to 16 kHz mono 16-bit PCM with ffmpeg,
  with 1 s of silence before and after.
- **Phonemes:**
  - `hey-zumi.wav`: `hˈeɪ zˈʊmi, ˈæsk wˈɜːk ɐsˈɪstənt tə sˈɛt ɐ mˈiːɾɪŋ wɪð oʊbˈɑːdə təmˈɑːɹoʊ ˈæftɚ θɹˈiː pˌiːˈɛm.`
    ("Hey Zumi, ask Work Assistant to set a meeting with Obada tomorrow after 3pm."). `zˈʊmi` rather than `zˈuːmi`:
    the spotter caught this voice's `zˈʊmi` at every speed tried, and missed its `zˈuːmi` at normal speed.
  - `look-alike.wav`: `hˈeɪ sˈæmi, ðə zˈuː ɪz klˈoʊzd.` ("Hey Sammy, the zoo is closed."), which must never wake.

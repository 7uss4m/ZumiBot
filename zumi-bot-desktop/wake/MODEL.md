# Wake word model

Keyword-spotting model `sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01` (zipformer transducer, BPE units, about
3.3 M parameters, trained on GigaSpeech XL with icefall). It runs through `sherpa-onnx` (`createKws`) for the "Hey Zumi"
wake word.

- Source: the official sherpa-onnx GitHub release
  `https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2`
  (SHA-256 `f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a`, 17,626,723 bytes).
- Model card and license text: the ModelScope page `pkufool/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01`
  (the README shipped in the archive), which states Apache License 2.0.
- License: Apache-2.0.

`scripts/fetchWakeModel.mjs` (`npm run fetch:wake`, run first by `npm run build`) downloads the archive, checks its
SHA-256, extracts the three int8 files below, checks each one's SHA-256 and writes them here. They are gitignored
(`wake/*.onnx`). `tokens.txt` is committed: the keyword table in `src/wake/keywords.ts` is checked against it.

| File | SHA-256 |
| --- | --- |
| `tokens.txt` (committed) | `fd2ded4050a55d2b1578870ba8697d02371980217806b7558bd0a5cc60f3ba53` |
| `encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx` | `1e721676515bcd42a186979733981213c66c80db680e1cc582dfedf3be76e678` |
| `decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx` | `e40ff43297abe815e8898494c17e71bba2152d9d40fa3eb803f75d0f7533329a` |
| `joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx` | `eae9da0c7e1e6c6a3f4cc42d167899c388f6c6701b94cb96320e4f55df79624c` |

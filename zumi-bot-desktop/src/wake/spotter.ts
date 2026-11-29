// The sherpa-onnx keyword spotter behind the engine's Spotter. `sherpa` is the loaded module (the process loads it from the
// folder main hands it, so a packaged build reads the copy under resources); the model files are read by real path.
import { join } from 'node:path'
import { keywordsText, WAKE_MODEL_FILES, WAKE_SCORE, WAKE_THRESHOLD } from './keywords'
import { SAMPLE_RATE, type Spotter } from './wakeEngine'

interface KwsStream {
  acceptWaveform(sampleRate: number, samples: Float32Array): void
}
interface Kws {
  createStream(): KwsStream
  isReady(s: KwsStream): boolean
  decode(s: KwsStream): void
  getResult(s: KwsStream): { keyword: string }
  reset(s: KwsStream): void
}

export function createSherpaSpotter(sherpa: { createKws(cfg: object): unknown }, modelDir: string): Spotter {
  const kws = sherpa.createKws({
    featConfig: { samplingRate: SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      transducer: {
        encoder: join(modelDir, WAKE_MODEL_FILES.encoder),
        decoder: join(modelDir, WAKE_MODEL_FILES.decoder),
        joiner: join(modelDir, WAKE_MODEL_FILES.joiner)
      },
      tokens: join(modelDir, 'tokens.txt'),
      provider: 'cpu',
      modelType: '',
      numThreads: 1,
      debug: 0,
      modelingUnit: 'bpe',
      bpeVocab: ''
    },
    maxActivePaths: 4,
    numTrailingBlanks: 1,
    keywordsScore: WAKE_SCORE,
    keywordsThreshold: WAKE_THRESHOLD,
    keywords: keywordsText()
  }) as Kws
  // One stream for the spotter's life; reset() clears its state instead of making a new one.
  const stream = kws.createStream()
  return {
    accept(samples) {
      stream.acceptWaveform(SAMPLE_RATE, samples)
      let hit = false
      while (kws.isReady(stream)) {
        kws.decode(stream)
        if (kws.getResult(stream).keyword !== '') {
          hit = true
          kws.reset(stream)
        }
      }
      return hit
    },
    reset: () => kws.reset(stream)
  }
}

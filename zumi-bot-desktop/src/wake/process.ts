// Entry of the wake utility process (electron-vite builds it as out/main/wakeProcess.js; main starts it with
// utilityProcess.fork). I/O only: blocks in from the page's port, engine decisions, messages out to main. Argv: the folder
// of the sherpa-onnx package and the folder of the model. Audio never leaves this process except as the clip's WAV, and
// nothing here logs audio or text.
import { createRequire } from 'node:module'
import { createSherpaSpotter } from './spotter'
import { createWakeEngine, SAMPLE_RATE, type WakeOut } from './wakeEngine'
import { encodeWav } from './wav'

const debug = process.env['ZUMIBOT_WAKE_DEBUG'] === '1'
const parent = process.parentPort
const [sherpaDir, modelDir, wakePhrase, wakeThresholdRaw] = process.argv.slice(2)
const wakeThreshold = wakeThresholdRaw ? Number(wakeThresholdRaw) : undefined

function main(): void {
  // Loaded from the folder main passes, not by name, so the packaged copy under resources works the same.
  const sherpa = createRequire(__filename)(sherpaDir) as { createKws(cfg: object): unknown }
  const engine = createWakeEngine(createSherpaSpotter(sherpa, modelDir, { wakePhrase, wakeThreshold }))

  const send = (o: WakeOut): void => {
    if (o.type === 'gate') {
      if (debug) console.log(`wake: gate ${o.level.toFixed(3)}`)
    } else if (o.type === 'clip') {
      const wav = encodeWav(o.pcm, SAMPLE_RATE)
      parent.postMessage({ type: 'clip', wav: wav.buffer })
    } else {
      if (o.type === 'wake' && debug) console.log('wake: hit')
      parent.postMessage(o)
    }
  }

  parent.on('message', (e) => {
    const port = e.ports[0]
    if (port) {
      port.on('message', (m) => {
        // A block off a MessagePort is a fresh array, which the engine may keep (it goes into the clip).
        if (m.data instanceof Float32Array) for (const o of engine.block(m.data)) send(o)
      })
      port.start()
      return
    }
    const type = (e.data as { type?: unknown } | null)?.type
    if (type === 'resume') engine.resume()
    else if (type === 'cancel') engine.cancel()
  })
}

try {
  main()
} catch (err) {
  console.error('wake process failed:', err instanceof Error ? err.message : String(err))
  process.exit(1)
}

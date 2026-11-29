// The hidden wake page: opens the default mic and streams ~100 ms blocks of 16 kHz audio to the wake process through
// the port the shell hands over. No logic beyond that; what is a wake word is decided in the wake process.
const status = (s) => window.zumibotWake.status(s)

let port = null // the MessagePort to the wake process
let open = null // { stream, ctx, group } for the running mic
let starting = false
let rerun = false // a devicechange that came while start() was still awaiting

async function defaultGroup() {
  try {
    const list = await navigator.mediaDevices.enumerateDevices()
    return list.find((d) => d.kind === 'audioinput' && d.deviceId === 'default')?.groupId ?? ''
  } catch {
    return ''
  }
}

// Stops the mic and closes the audio context, whichever of the two exist.
function release(stream, ctx) {
  if (stream) {
    for (const t of stream.getTracks()) {
      t.onended = null
      t.stop()
    }
  }
  if (ctx) void ctx.close().catch(() => {})
}

function close() {
  if (!open) return
  const { stream, ctx } = open
  open = null
  release(stream, ctx)
}

async function start() {
  if (starting || !port) return
  starting = true
  close()
  // Outside the try: a failure after the mic opened must still release it, or the OS indicator stays lit.
  let stream = null
  let ctx = null
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    })
    ctx = new AudioContext({ sampleRate: 16000 })
    await ctx.audioWorklet.addModule('./wakeWorklet.js')
    const node = new AudioWorkletNode(ctx, 'wake-blocks', { numberOfInputs: 1, numberOfOutputs: 0 })
    node.port.onmessage = (e) => {
      const block = e.data
      // Cloned, not transferred: a transferred buffer reaches the utility process as null.
      if (port && block instanceof Float32Array) port.postMessage(block)
    }
    ctx.createMediaStreamSource(stream).connect(node)
    open = { stream, ctx, group: await defaultGroup() }
    // A device that goes away ends its track; main shows "Microphone not available" and decides about a retry.
    for (const t of stream.getAudioTracks()) t.onended = () => status('lost')
    status('ok')
  } catch (err) {
    release(stream, ctx)
    status(err && (err.name === 'NotAllowedError' || err.name === 'SecurityError') ? 'denied' : 'failed')
  } finally {
    starting = false
    // The device list changed while the mic was being opened: what was opened may not be the new default.
    if (rerun) {
      rerun = false
      void start()
    }
  }
}

// The same mic unplugged and plugged back keeps its group, so only its ended tracks tell that it has to be opened again.
const lost = (stream) => stream.getAudioTracks().every((t) => t.readyState === 'ended')

// A headset plugged in changes the default input, a mic plugged back in leaves ended tracks, and a start that found no mic
// leaves nothing open: open the mic again so the device that is there now is the one heard.
navigator.mediaDevices.addEventListener('devicechange', async () => {
  if (starting) {
    rerun = true
    return
  }
  if (!open || lost(open.stream)) return void start()
  const group = await defaultGroup()
  // A start may have begun during the lookup: it re-runs once it is done.
  if (starting) rerun = true
  else if (open && group !== '' && group !== open.group) void start()
})

window.addEventListener('message', (e) => {
  if (e.source !== window || e.data !== 'wake-port' || !e.ports[0]) return
  port = e.ports[0]
  port.start()
  void start()
})

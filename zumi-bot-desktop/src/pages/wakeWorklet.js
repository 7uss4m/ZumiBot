// Collects the mic's 128-sample frames into ~100 ms blocks. Each block is a fresh array, posted with its buffer
// transferred, so no buffer is ever reused (the wake process keeps what it receives).
const BLOCK = 1600 // 100 ms at 16 kHz

class WakeBlocks extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buf = new Float32Array(BLOCK)
    this.at = 0
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0]
    if (!ch) return true
    let i = 0
    while (i < ch.length) {
      const n = Math.min(ch.length - i, BLOCK - this.at)
      this.buf.set(ch.subarray(i, i + n), this.at)
      this.at += n
      i += n
      if (this.at === BLOCK) {
        const out = this.buf
        this.buf = new Float32Array(BLOCK)
        this.at = 0
        this.port.postMessage(out, [out.buffer])
      }
    }
    return true
  }
}

registerProcessor('wake-blocks', WakeBlocks)

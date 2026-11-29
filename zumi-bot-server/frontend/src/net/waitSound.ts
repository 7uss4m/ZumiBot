let ctx: AudioContext | null = null

/** A short two-note chime at `hz`. Never throws: a browser that blocks audio before a user gesture just stays silent. */
export function playTone(hz: number): void {
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AC) return
    ctx ??= new AC()
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
    const t0 = ctx.currentTime
    for (const [i, f] of [hz, hz * 1.5].entries()) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      const start = t0 + i * 0.12
      osc.type = 'sine'
      osc.frequency.value = f
      gain.gain.setValueAtTime(0.0001, start)
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.22)
      osc.connect(gain).connect(ctx.destination)
      osc.start(start)
      osc.stop(start + 0.25)
    }
  } catch {
    // no audio device or context: no sound
  }
}

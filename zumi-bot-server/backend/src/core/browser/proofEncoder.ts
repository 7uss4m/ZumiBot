import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { closeSync, openSync, statSync } from 'node:fs'
import { chmod, rm, stat } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { PROOF } from '@zumibot/shared/proof'

const PENDING_MAX = 32 * 1024 * 1024
function run(binary: string, args: string[], env = process.env): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(binary, args, { env, timeout: 30_000, maxBuffer: 1024 * 1024 }, (error, stdout) => resolve(error ? null : stdout))
  })
}
export async function findEncoder(env: NodeJS.ProcessEnv): Promise<string | null> {
  for (const dir of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
    const path = join(dir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
    const text = await run(path, ['-hide_banner', '-encoders'], env)
    if (text?.split('\n').some((line) => /^\s*V\S*\s+libx264\s/.test(line))) return path
  }
  return null
}

/** Encodes only approved frames with a bounded output reservation. */
export class ProofEncoder {
  private reservedBytes = 0
  private child?: ChildProcessWithoutNullStreams
  private exited: Promise<boolean>
  private ownsOutput = false
  private failed = false
  private ended = false
  private frames = 0
  private result?: Promise<{ ok: boolean; frames: number; bytes: number }>
  private readonly maxMs: number
  private readonly maxBytes: number
  constructor(private o: { ffmpeg: string; out: string; maxMs?: number; maxBytes?: number }) {
    this.maxMs = o.maxMs ?? PROOF.maxMs
    this.maxBytes = o.maxBytes ?? PROOF.maxBytes
    this.reservedBytes = 8192 + Math.min(500_000, Math.floor(this.maxBytes / 4))
    try {
      closeSync(openSync(o.out, 'wx', 0o600))
      this.ownsOutput = true
      this.child = spawn(
        o.ffmpeg,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          '-f',
          'image2pipe',
          '-c:v',
          'mjpeg',
          '-framerate',
          String(PROOF.fps),
          '-i',
          '-',
          '-vf',
          'scale=in_range=pc:out_range=tv,pad=ceil(iw/2)*2:ceil(ih/2)*2,format=yuv420p',
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '23',
          '-maxrate',
          '2000k',
          '-bufsize',
          String(Math.min(4_000_000, Math.floor(this.maxBytes / 4) * 8)),
          '-movflags',
          '+faststart',
          o.out
        ],
        { stdio: 'pipe' }
      )
      this.child.stdout.resume()
      this.child.stderr.resume()
      this.child.stdin.on('error', () => {
        this.failed = true
      })
      this.exited = new Promise((resolve) => {
        this.child!.on('error', () => {
          this.failed = true
        })
        this.child!.once('close', (code) => resolve(code === 0))
      })
    } catch {
      this.failed = true
      this.exited = Promise.resolve(false)
    }
  }
  write(jpeg: Buffer): 'ok' | 'limit' | 'failed' {
    if (this.failed || this.ended || !this.child) return 'failed'
    if (((this.frames + 1) * 1000) / PROOF.fps > this.maxMs) return 'limit'
    try {
      if (this.child.stdin.writableLength + jpeg.length > PENDING_MAX) {
        this.failed = true
        this.child.kill('SIGKILL')
        return 'failed'
      }
      // Reserve buffered encoder output before accepting another frame.
      const reservation = 2000_000 / 8 / PROOF.fps + 64
      if (Math.max(statSync(this.o.out).size, this.reservedBytes) + reservation > this.maxBytes) return 'limit'
      this.reservedBytes += reservation
      this.child.stdin.write(jpeg)
      this.frames++
      return 'ok'
    } catch {
      this.failed = true
      this.child.kill('SIGKILL')
      return 'failed'
    }
  }
  finish(): Promise<{ ok: boolean; frames: number; bytes: number }> {
    this.result ??= this.complete()
    return this.result
  }
  private async complete(): Promise<{ ok: boolean; frames: number; bytes: number }> {
    this.ended = true
    this.child?.stdin.end()
    const timer = setTimeout(() => {
      this.failed = true
      this.child?.kill('SIGKILL')
    }, 30_000)
    let success: boolean
    try {
      success = await this.exited
    } finally {
      clearTimeout(timer)
    }
    const bytes = await stat(this.o.out).then(
      (s) => s.size,
      () => 0
    )
    const ok = success && !this.failed && this.frames > 0 && bytes > 0 && bytes <= this.maxBytes
    if (!ok && this.ownsOutput) await rm(this.o.out, { force: true })
    return { ok, frames: this.frames, bytes: ok ? bytes : 0 }
  }
  async kill(): Promise<void> {
    this.failed = true
    this.ended = true
    this.child?.kill('SIGKILL')
    await this.exited
    if (this.ownsOutput) await rm(this.o.out, { force: true })
  }
}
export async function cutFrame(ffmpeg: string, clip: string, atMs: number, out: string): Promise<boolean> {
  if (!Number.isFinite(atMs) || atMs < 0) return false
  let ownsOutput = false
  try {
    closeSync(openSync(out, 'wx', 0o600))
    ownsOutput = true
    const result = await run(ffmpeg, ['-v', 'error', '-y', '-ss', String(atMs / 1000), '-i', clip, '-frames:v', '1', '-threads', '1', out])
    if (result === null || (await stat(out)).size === 0) throw new Error('frame_failed')
    await chmod(out, 0o600)
    return true
  } catch {
    if (ownsOutput) await rm(out, { force: true })
    return false
  }
}

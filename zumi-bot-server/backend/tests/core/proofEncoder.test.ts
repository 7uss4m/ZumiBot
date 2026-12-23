import { execFile } from 'node:child_process'
import { mkdtemp, readFile, writeFile, chmod, rm, stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cutFrame, findEncoder, ProofEncoder } from '../../src/core/browser/proofEncoder'

const exec = promisify(execFile)
const ffmpeg = await findEncoder(process.env)
const dirs: string[] = []
const encoders: ProofEncoder[] = []
afterEach(async () => {
  await Promise.all(encoders.splice(0).map((e) => e.kill()))
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})
async function output() {
  const dir = await mkdtemp(join(tmpdir(), 'proof-encoder-'))
  dirs.push(dir)
  return join(dir, 'clip.mp4')
}
async function jpeg(color: string, size = '64x64') {
  return (
    await exec(
      ffmpeg!,
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=' + color + ':s=400x700,scale=' + size,
        '-frames:v',
        '1',
        '-threads',
        '1',
        '-f',
        'image2pipe',
        '-c:v',
        'mjpeg',
        '-'
      ],
      { encoding: 'buffer' }
    )
  ).stdout
}
function encoder(out: string, maxMs?: number) {
  const e = new ProofEncoder({ ffmpeg: ffmpeg!, out, maxMs })
  encoders.push(e)
  return e
}
describe.skipIf(!ffmpeg)('proofEncoder (skipped when ffmpeg with libx264 is unavailable)', () => {
  it('encodes 50 frames as h264 yuv420p at 25 fps', async () => {
    const out = await output(),
      e = encoder(out),
      red = await jpeg('red')
    for (let i = 0; i < 50; i++) expect(e.write(red)).toBe('ok')
    expect(await e.finish()).toMatchObject({ ok: true, frames: 50 })
    const data = JSON.parse((await exec('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', out], { encoding: 'utf8' })).stdout)
    expect(data.streams[0]).toMatchObject({ codec_name: 'h264', pix_fmt: 'yuv420p', r_frame_rate: '25/1', nb_frames: '50' })
    if (process.platform !== 'win32') expect((await stat(out)).mode & 0o777).toBe(0o600)
  })
  it('pads a 375x667 page to an encodable even size', async () => {
    const out = await output()
    const e = encoder(out)
    e.write(await jpeg('blue', '375x667'))
    expect((await e.finish()).ok).toBe(true)
    const data = JSON.parse((await exec('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', out])).stdout)
    expect(data.streams[0]).toMatchObject({ width: 376, height: 668 })
  })
  it('limits duration after ten frames and leaves playable output', async () => {
    const out = await output(),
      e = encoder(out, 400),
      red = await jpeg('red')
    for (let i = 0; i < 10; i++) expect(e.write(red)).toBe('ok')
    expect(e.write(red)).toBe('limit')
    expect(await e.finish()).toMatchObject({ ok: true, frames: 10 })
    await exec('ffprobe', ['-v', 'error', out])
  })
  it('keeps a playable clip under a small byte cap with buffered noisy frames', async () => {
    const out = await output()
    const maxBytes = 128 * 1024
    const e = new ProofEncoder({ ffmpeg: ffmpeg!, out, maxBytes })
    encoders.push(e)
    const noisy = (
      await exec(
        ffmpeg!,
        [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          'nullsrc=s=256x256,geq=random(1)*255:128:128',
          '-frames:v',
          '1',
          '-threads',
          '1',
          '-f',
          'image2pipe',
          '-c:v',
          'mjpeg',
          '-'
        ],
        { encoding: 'buffer' }
      )
    ).stdout
    let answer = e.write(noisy)
    for (let n = 0; n < 500 && answer === 'ok'; n++) answer = e.write(noisy)
    expect(answer).toBe('limit')
    expect(await e.finish()).toMatchObject({ ok: true })
    expect((await stat(out)).size).toBeLessThanOrEqual(maxBytes)
    await exec('ffprobe', ['-v', 'error', out])
  })
  it('fails rather than buffering over 32 MiB', async () => {
    const e = encoder(await output())
    expect(e.write(Buffer.alloc(33 * 1024 * 1024))).toBe('failed')
    expect((await e.finish()).ok).toBe(false)
  })
  it('kills its child and removes output', async () => {
    const out = await output(),
      e = encoder(out)
    e.write(await jpeg('red'))
    await e.kill()
    expect(e.write(await jpeg('red'))).toBe('failed')
    await expect(stat(out)).rejects.toThrow()
  })
  it('rejects missing libx264 and empty PATH', async () => {
    const script = (await output()) + '.sh'
    await writeFile(script, '#!/bin/sh\necho " V..... mjpeg"\n')
    await chmod(script, 0o700)
    expect(await findEncoder({ PATH: '' })).toBeNull()
    // The lookup must use the supplied environment.
    const fake = join(script, '..', 'ffmpeg')
    await writeFile(fake, '#!/bin/sh\necho " V..... mjpeg"\n')
    await chmod(fake, 0o700)
    expect(await findEncoder({ PATH: join(fake, '..') })).toBeNull()
  })
  it('preserves an existing output when exclusive creation fails', async () => {
    const out = await output()
    await writeFile(out, 'existing')
    const e = encoder(out)
    expect((await e.finish()).ok).toBe(false)
    await e.kill()
    expect(await cutFrame(ffmpeg!, out, 0, out)).toBe(false)
    expect(await readFile(out, 'utf8')).toBe('existing')
  })
  it('cuts a blue frame at 400 ms from a red then blue clip', async () => {
    const out = await output(),
      e = encoder(out),
      red = await jpeg('red'),
      blue = await jpeg('blue')
    for (let i = 0; i < 20; i++) e.write(i < 5 ? red : blue)
    expect((await e.finish()).ok).toBe(true)
    const picture = out + '.jpg'
    expect(await cutFrame(ffmpeg!, out, 400, picture)).toBe(true)
    const rgb = (
      await exec(ffmpeg!, ['-v', 'error', '-i', picture, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {
        encoding: 'buffer'
      })
    ).stdout
    expect(rgb[2]).toBeGreaterThan(200)
    expect(rgb[0]).toBeLessThan(30)
  })
})

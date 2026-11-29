import { afterEach, describe, expect, it, vi } from 'vitest'
import { PACK_LIMITS, PACK_TEXT, type ExportRequest } from '@zumibot/shared/agentPack'
import { PackDownloadError, PackUploadError, downloadPack, knownSentence, packError, stagePack } from '../src/net/agentPacks'
import type { PackReview } from '@zumibot/shared/agentPackReview'

const req: ExportRequest = {
  agent: 'reviewer',
  name: 'dev-team',
  description: '',
  skills: [],
  workflows: ['w1'],
  routines: [],
  omitKeys: []
}

afterEach(() => vi.unstubAllGlobals())

describe('knownSentence', () => {
  it('accepts fixed sentences and the ones built around a name or file', () => {
    expect(knownSentence(PACK_TEXT.tooBig)).toBe(PACK_TEXT.tooBig)
    expect(knownSentence(PACK_TEXT.agentShape('reviewer'))).toBe(PACK_TEXT.agentShape('reviewer'))
    expect(knownSentence(PACK_TEXT.secretInFile('agents/reviewer.md'))).not.toBeNull()
  })
  it('refuses anything else, however it is shaped', () => {
    expect(knownSentence('ENOENT: /home/alice/x')).toBeNull()
    expect(knownSentence('')).toBeNull()
    expect(knownSentence(PACK_TEXT.tooBig + ' /home/alice')).toBeNull()
    expect(knownSentence('x\n' + PACK_TEXT.agentShape('a'))).toBeNull()
  })
})

describe('packError', () => {
  it('says what went wrong in fixed words', () => {
    expect(packError(null)).toBe('Download failed. Check the connection and try again.')
    expect(packError(401)).toBe('Signed out. Sign in again to download.')
    expect(packError(413)).toBe('This pack is too large to download.')
    expect(packError(500)).toBe('Download failed. Try again.')
  })
  it('shows the server sentence of a 422 only when it is one the server is known to send', () => {
    expect(packError(422, PACK_TEXT.roomGone)).toBe(PACK_TEXT.roomGone)
    expect(packError(422, 'internal: stack trace at /srv/app.js')).toBe(PACK_TEXT.exportFailed)
    expect(packError(422, null)).toBe(PACK_TEXT.exportFailed)
  })
  it('never echoes a server string that is not a PACK_TEXT value, whatever the status', () => {
    for (const status of [null, 400, 401, 404, 413, 500]) expect(packError(status, 'secret detail')).not.toContain('secret')
  })
})

function stubSave() {
  const clicks: { href: string; download: string }[] = []
  const blobs: Blob[] = []
  vi.stubGlobal('document', {
    createElement: () => {
      const a = { href: '', download: '', click: () => clicks.push({ href: a.href, download: a.download }) }
      return a
    }
  })
  vi.stubGlobal('URL', {
    createObjectURL: (b: Blob) => (blobs.push(b), 'blob:pack'),
    revokeObjectURL: () => {}
  })
  return { clicks, blobs }
}

describe('downloadPack', () => {
  it('fetches the export route and saves the zip under the pack name', async () => {
    const save = stubSave()
    const fetch = vi.fn(async () => new Response(new Uint8Array([80, 75, 3, 4]), { headers: { 'Content-Type': 'application/zip' } }))
    vi.stubGlobal('fetch', fetch)
    await downloadPack(req)
    expect(fetch).toHaveBeenCalledWith('/api/packs/export?agent=reviewer&name=dev-team&description=&workflow=w1', {
      credentials: 'same-origin',
      cache: 'no-store'
    })
    expect(save.clicks).toEqual([{ href: 'blob:pack', download: 'dev-team.zumipack' }])
    expect(save.blobs[0]!.size).toBe(4)
  })

  it('turns a failure into a PackDownloadError with fixed text, never the body', async () => {
    const save = stubSave()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"secret detail"}', { status: 500 }))
    )
    const err = await downloadPack(req).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(PackDownloadError)
    expect((err as Error).message).toBe('Download failed. Try again.')
    expect(save.clicks).toEqual([])
  })

  it('shows a known 422 sentence, and a dropped connection reads as one', async () => {
    stubSave()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: PACK_TEXT.workflowGone }), { status: 422 }))
    )
    expect(((await downloadPack(req).catch((e: unknown) => e)) as Error).message).toBe(PACK_TEXT.workflowGone)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('network')
      })
    )
    expect(((await downloadPack(req).catch((e: unknown) => e)) as Error).message).toBe(packError(null))
  })
})

describe('packError for an upload or an install', () => {
  it('speaks of the import, not a download', () => {
    expect(packError(null, null, 'upload')).toBe('Upload failed. Check the connection and try again.')
    expect(packError(401, null, 'upload')).toBe('Signed out. Sign in again to import.')
    expect(packError(413, null, 'upload')).toBe(PACK_TEXT.tooBig)
    expect(packError(500, null, 'upload')).toBe('Upload failed. Try again.')
    expect(packError(null, null, 'install')).toBe('Install failed. Check the connection and try again.')
    expect(packError(500, null, 'install')).toBe('Install failed. Try again.')
  })
  it('shows a known 422 sentence and a fixed fallback otherwise', () => {
    expect(packError(422, PACK_TEXT.unsafeEntry, 'upload')).toBe(PACK_TEXT.unsafeEntry)
    expect(packError(422, '/home/alice/x.zip', 'upload')).toBe(PACK_TEXT.notZip)
    expect(packError(422, PACK_TEXT.nameTaken('coder'), 'install')).toBe(PACK_TEXT.nameTaken('coder'))
    expect(packError(422, 'ENOENT /srv', 'install')).toBe(PACK_TEXT.installFailed)
    expect(packError(422, null, 'install')).toBe(PACK_TEXT.installFailed)
  })
})

describe('stagePack', () => {
  const review = { token: 'tok', name: 'dev-team' } as PackReview
  const file = (bytes = 4): Blob => new Blob([new Uint8Array(bytes)])

  it('posts the raw bytes as application/zip with same-origin credentials and returns the review', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(review), { status: 200 }))
    vi.stubGlobal('fetch', fetch)
    const blob = file()
    expect(await stagePack(blob)).toEqual(review)
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe('/api/packs/stage')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(blob)
    expect(init.credentials).toBe('same-origin')
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/zip')
  })

  it('refuses a file over the upload cap before uploading anything', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const big = { size: PACK_LIMITS.uploadBytes + 1 } as Blob
    const err = await stagePack(big).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(PackUploadError)
    expect((err as Error).message).toBe(PACK_TEXT.tooBig)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('shows a known 422 sentence, a fixed one for anything else, and never the body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: PACK_TEXT.badManifest }), { status: 422 }))
    )
    expect(((await stagePack(file()).catch((e: unknown) => e)) as Error).message).toBe(PACK_TEXT.badManifest)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'secret detail' }), { status: 500 }))
    )
    const msg = ((await stagePack(file()).catch((e: unknown) => e)) as Error).message
    expect(msg).toBe('Upload failed. Try again.')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'x' }), { status: 413 }))
    )
    expect(((await stagePack(file()).catch((e: unknown) => e)) as Error).message).toBe(PACK_TEXT.tooBig)
  })

  it('reads a dropped connection or an unreadable answer as a fixed sentence', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('network')
      })
    )
    expect(((await stagePack(file()).catch((e: unknown) => e)) as Error).message).toBe(packError(null, null, 'upload'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>', { status: 200 }))
    )
    expect(((await stagePack(file()).catch((e: unknown) => e)) as Error).message).toBe(packError(500, null, 'upload'))
  })
})

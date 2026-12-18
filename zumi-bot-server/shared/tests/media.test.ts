import { describe, expect, it } from 'vitest'
import {
  MEDIA_PER_MESSAGE,
  mediaPaths,
  mediaRouteImage,
  mediaTypeOf,
  mediaUrl,
  replyFilePath,
  replyFileUrl,
  servedTypeOf
} from '../src/media'

describe('mediaPaths', () => {
  it('finds paths in inline code and in bare text, in order, once each', () => {
    const text =
      'Rendered `out/final.mp4` (41 MB). Full path: /home/me/solar/out/final.mp4.\nAlso out/final.mp4 and ~/clips/a.webm, plus voice.MP3!'
    expect(mediaPaths(text)).toEqual(['out/final.mp4', '/home/me/solar/out/final.mp4', '~/clips/a.webm', 'voice.MP3'])
  })

  it('keeps spaces inside inline code', () => {
    expect(mediaPaths('Saved to `out/my clip.mov`.')).toEqual(['out/my clip.mov'])
  })

  it('reads a markdown link target and ./ or ../ paths', () => {
    expect(mediaPaths('[watch](./render/a.mp4) or (../b.wav)')).toEqual(['./render/a.mp4', '../b.wav'])
  })

  it('skips URLs, fenced code, other extensions and words that only end like one', () => {
    const text = [
      'See https://example.com/a.mp4 and logo.png, notes.mp4x, mp4 files.',
      '```bash',
      'ffmpeg -i in.mov out/fenced.mp4',
      '```',
      'Done.'
    ].join('\n')
    expect(mediaPaths(text)).toEqual([])
  })

  it('stops at the per-message cap', () => {
    const text = Array.from({ length: 10 }, (_, i) => `clip${i}.mp4`).join(' ')
    expect(mediaPaths(text)).toHaveLength(MEDIA_PER_MESSAGE)
  })
})

describe('mediaTypeOf', () => {
  it('knows video and audio by extension only', () => {
    expect(mediaTypeOf('a/b.MP4')).toEqual({ kind: 'video', mime: 'video/mp4' })
    expect(mediaTypeOf('x.wav')?.kind).toBe('audio')
    expect(mediaTypeOf('x.svg')).toBeNull()
    expect(mediaTypeOf('dir.mp4/file')).toBeNull()
    expect(mediaTypeOf('noext')).toBeNull()
  })
})

describe('mediaUrl', () => {
  it('puts the path in the query, encoded', () => {
    expect(mediaUrl('c1', 'out/my clip.mp4')).toBe('/api/media/c1?path=out%2Fmy%20clip.mp4')
    expect(mediaUrl('c1', 'a.mp4', true)).toBe('/api/media/c1?path=a.mp4&download=1')
  })
})

describe('reply files', () => {
  it('servedTypeOf knows media and raster images, not SVG', () => {
    expect(servedTypeOf('a/b.JPG')).toEqual({ kind: 'image', mime: 'image/jpeg' })
    expect(servedTypeOf('a.mp4')?.kind).toBe('video')
    expect(servedTypeOf('a.svg')).toBeNull()
    expect(servedTypeOf('dir.png/x')).toBeNull()
  })

  it('replyFilePath reads file URLs and disk paths, decoded, and leaves web, data and app URLs', () => {
    expect(replyFilePath('file:///home/me/brain/post.jpg')).toBe('/home/me/brain/post.jpg')
    expect(replyFilePath('file://localhost/home/me/my%20shot.png')).toBe('/home/me/my shot.png')
    expect(replyFilePath('/home/me/post.jpg')).toBe('/home/me/post.jpg')
    expect(replyFilePath('~/out/a.webp')).toBe('~/out/a.webp')
    expect(replyFilePath('out/my%20clip.mp4')).toBe('out/my clip.mp4')
    for (const u of [
      'https://x.com/a.png',
      'data:image/png;base64,AA',
      '//x.com/a.png',
      '/api/attachments/c/1/a.png',
      'file://other-host/a.png',
      '/home/me/notes.txt',
      '/home/me/logo.svg',
      '#a.png'
    ])
      expect(replyFilePath(u), u).toBeNull()
  })

  it('replyFileUrl points at the media route; mediaRouteImage reads it back for images only', () => {
    const url = replyFileUrl('c1', 'file:///h/post.jpg')!
    expect(url).toBe(mediaUrl('c1', '/h/post.jpg'))
    expect(mediaRouteImage(url)).toBe('/h/post.jpg')
    expect(mediaRouteImage(mediaUrl('c1', 'out/a.mp4'))).toBeNull()
    expect(mediaRouteImage('/chat/c1')).toBeNull()
    expect(replyFileUrl('c1', 'https://x.com/a.png')).toBeNull()
  })
})

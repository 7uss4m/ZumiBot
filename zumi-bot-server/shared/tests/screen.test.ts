import { describe, expect, it } from 'vitest'
import { screenImageInfo, screenResultText } from '../src/screen'

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]
const be16 = (n: number) => [(n >>> 8) & 255, n & 255]

function png(w: number, h: number): Uint8Array {
  return Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...be32(13),
    0x49,
    0x48,
    0x44,
    0x52,
    ...be32(w),
    ...be32(h),
    8,
    6,
    0,
    0,
    0,
    0,
    0,
    0,
    0
  ])
}

// SOI, one APP0 segment to skip, then the frame header (SOF0 = 0xc0, SOF2 = 0xc2).
function jpeg(w: number, h: number, marker: number): Uint8Array {
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...be16(4), 0, 0, 0xff, marker, ...be16(11), 8, ...be16(h), ...be16(w), 1, 1, 0x11, 0])
}

describe('screenImageInfo', () => {
  it('reads PNG size', () => expect(screenImageInfo(png(1920, 1080))).toEqual({ mime: 'image/png', width: 1920, height: 1080 }))
  it('reads baseline and progressive JPEG size', () => {
    expect(screenImageInfo(jpeg(1280, 800, 0xc0))).toEqual({ mime: 'image/jpeg', width: 1280, height: 800 })
    expect(screenImageInfo(jpeg(1280, 800, 0xc2))?.width).toBe(1280)
  })
  it('refuses other or truncated bytes', () => {
    expect(screenImageInfo(new TextEncoder().encode('GIF89a'))).toBeNull()
    expect(screenImageInfo(png(10, 10).subarray(0, 20))).toBeNull()
    expect(screenImageInfo(jpeg(10, 10, 0xc0).subarray(0, 14))).toBeNull()
    expect(screenImageInfo(new Uint8Array())).toBeNull()
  })
})

describe('screenResultText', () => {
  it('maps outcomes to fixed texts', () => {
    expect(screenResultText('denied')).toBe('The user did not share their screen.')
    expect(screenResultText('stopped')).toBe('The user stopped sharing.')
    expect(screenResultText('expired')).toBe('No answer from the user in time.')
    expect(screenResultText('interrupted')).toBe('Screen sharing is unavailable in this run.')
    expect(screenResultText('unavailable')).toBe('Screen sharing is unavailable in this run.')
  })
})

import { describe, expect, it } from 'vitest'
import {
  isPreviewLabel,
  isPublicBlockedPath,
  parsePreviewHost,
  parseSlotRange,
  previewSlotsFullText,
  publicExpiry
} from '@zumibot/shared/preview'

const cfgD = { domain: 'preview.ex.com', slots: [], originHost: 'zumi.ex.com', originPort: null }
const cfgP = { domain: null, slots: [9100, 9101], originHost: 'zumi.ex.com', originPort: null }

describe('parsePreviewHost', () => {
  it('reads a label under the preview domain, case-insensitively', () => {
    expect(parsePreviewHost('abcdefghijklmnopqrstuvwxyz.preview.ex.com', cfgD)).toEqual({
      kind: 'label',
      label: 'abcdefghijklmnopqrstuvwxyz'
    })
    expect(parsePreviewHost('ABCDEFGHIJKLMNOPQRSTUVWXYZ.Preview.EX.com', cfgD)).toEqual({
      kind: 'label',
      label: 'abcdefghijklmnopqrstuvwxyz'
    })
  })
  it('flags malformed hosts under the domain', () => {
    expect(parsePreviewHost('Bad_Label.preview.ex.com', cfgD)).toEqual({ kind: 'previewOther' })
    expect(parsePreviewHost('a.b.preview.ex.com', cfgD)).toEqual({ kind: 'previewOther' })
  })
  it('returns null for the ZumiBot host', () => {
    expect(parsePreviewHost('zumi.ex.com', cfgD)).toBeNull()
  })
  it('reads slot ports', () => {
    expect(parsePreviewHost('zumi.ex.com:9101', cfgP)).toEqual({ kind: 'slot', slot: 9101 })
    expect(parsePreviewHost('zumi.ex.com:9199', cfgP)).toEqual({ kind: 'previewOther' })
  })
})

describe('parsePreviewHost with an origin port', () => {
  const cfgL = { domain: null, slots: [9100, 9101], originHost: '127.0.0.1', originPort: 4317 }
  it('keeps the origin itself out of preview handling', () => {
    expect(parsePreviewHost('127.0.0.1:4317', cfgL)).toBeNull()
    expect(parsePreviewHost('127.0.0.1:9100', cfgL)).toEqual({ kind: 'slot', slot: 9100 })
    expect(parsePreviewHost('127.0.0.1:9199', cfgL)).toEqual({ kind: 'previewOther' })
  })
})

describe('parsePreviewHost trailing dot and ports', () => {
  const L = 'abcdefghijklmnopqrstuvwxyz'
  it('ignores a trailing dot', () => {
    expect(parsePreviewHost(`${L}.preview.ex.com.`, cfgD)).toEqual({ kind: 'label', label: L })
    expect(parsePreviewHost('zumi.ex.com.', cfgD)).toBeNull()
  })
  it('handles ports on the preview domain', () => {
    const cfg = { ...cfgD, originPort: 8443 }
    expect(parsePreviewHost(`${L}.preview.ex.com:8443`, cfg)).toEqual({ kind: 'label', label: L })
    expect(parsePreviewHost(`${L}.preview.ex.com:9999`, cfg)).toEqual({ kind: 'previewOther' })
    expect(parsePreviewHost(`${L}.preview.ex.com:443`, cfgD)).toEqual({ kind: 'label', label: L })
  })
  it('treats the default port on the origin as the origin', () => {
    expect(parsePreviewHost('zumi.ex.com:443', cfgP)).toBeNull()
  })
})

describe('isPreviewLabel and parseSlotRange', () => {
  it('checks the label shape', () => {
    expect(isPreviewLabel('abcdefghijklmnopqrstuvwxyz')).toBe(true)
    expect(isPreviewLabel('abcdefghijklmnopqrstuvwxy1')).toBe(false)
  })
  it('parses ranges', () => {
    expect(parseSlotRange('9100-9109')).toHaveLength(10)
    expect(parseSlotRange('9100-9200')).toBeNull()
    expect(parseSlotRange('9109-9100')).toBeNull()
    expect(parseSlotRange('100-105')).toBeNull()
  })
  it('words the full-slots message', () => {
    expect(previewSlotsFullText(3)).toBe('No preview slot free (3 in use)')
  })
})

describe('isPublicBlockedPath', () => {
  it('blocks traversal and dev-server internals after decoding', () => {
    for (const p of [
      '/@fs/etc/passwd',
      '/%40fs/etc/passwd',
      '/a/..%2f..%2fetc',
      '/%252e%252e/x',
      '/__open-in-editor?file=x',
      '/a\\..\\b',
      '/%E0%A4%A',
      '/a%3F/../x',
      '/..%3F'
    ])
      expect(isPublicBlockedPath(p)).toBe(true)
  })
  it('allows normal app paths', () => {
    for (const p of ['/', '/src/main.tsx', '/@vite/client', '/node_modules/.vite/deps/react.js', '/ok?q=%', '/ok?x=\\'])
      expect(isPublicBlockedPath(p)).toBe(false)
  })
})

describe('publicExpiry', () => {
  it('caps at the process end', () => {
    expect(publicExpiry(0, '4h', 3600_000)).toBe(3600_000)
    expect(publicExpiry(0, '1h', 10 * 3600_000)).toBe(3600_000)
    expect(publicExpiry(5, 'process', 99)).toBe(99)
  })
})

it.each(['//@fs/x', '///@fs/x', '/./@fs', '/%2e/@fs/x', '/%2f@fs/x', '/a/./x'])('blocks ambiguous public path %s', (path) => {
  expect(isPublicBlockedPath(path)).toBe(true)
})

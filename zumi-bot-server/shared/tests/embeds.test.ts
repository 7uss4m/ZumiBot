import { describe, expect, it } from 'vitest'
import { EMBED_COPY, EMBED_DEFAULTS, embedScriptTag, isPublicKey, isVisitorId, parseEmbedInput, shortId } from '@zumibot/shared/embeds'

const valid = {
  name: 'acme-docs',
  agent: 'docs-helper',
  folder: '/srv/acme/docs',
  origins: ['https://acme.com', 'https://www.acme.com:8443'],
  enabled: true,
  greeting: 'Hi! Ask me about Acme.',
  title: 'Acme help',
  color: '#1a2b3c',
  dailyCapUsd: 5,
  visitorDailyCapUsd: 0.25,
  visitorDailyMessages: 10
}
const off = { httpLocalhost: false }
const withOverrides = (o: Record<string, unknown>) => ({ ...valid, ...o })

describe('parseEmbedInput', () => {
  it('accepts a full valid input', () => {
    expect(parseEmbedInput(valid, off)).toEqual(valid)
  })

  it('rejects an http origin', () => {
    expect(() => parseEmbedInput(withOverrides({ origins: ['http://acme.com'] }), off)).toThrow(/allowed sites/i)
  })

  it('accepts http://localhost:<port> only when the dev hook is on', () => {
    const raw = withOverrides({ origins: ['http://localhost:5173'] })
    expect(() => parseEmbedInput(raw, off)).toThrow(/allowed sites/i)
    expect(parseEmbedInput(raw, { httpLocalhost: true }).origins).toEqual(['http://localhost:5173'])
  })

  it('rejects other http hosts even with the dev hook', () => {
    expect(() => parseEmbedInput(withOverrides({ origins: ['http://acme.com'] }), { httpLocalhost: true })).toThrow(/allowed sites/i)
    expect(() => parseEmbedInput(withOverrides({ origins: ['http://localhost'] }), { httpLocalhost: true })).toThrow(/allowed sites/i)
  })

  it('rejects 0 and 21 origins, accepts 20', () => {
    expect(() => parseEmbedInput(withOverrides({ origins: [] }), off)).toThrow(/allowed sites/i)
    const many = (n: number) => Array.from({ length: n }, (_, i) => `https://s${i}.acme.com`)
    expect(() => parseEmbedInput(withOverrides({ origins: many(21) }), off)).toThrow(/allowed sites/i)
    expect(parseEmbedInput(withOverrides({ origins: many(20) }), off).origins).toHaveLength(20)
  })

  it('rejects origins that are not plain origins', () => {
    for (const o of ['https://acme.com/x', 'https://acme.com/', 'https://acme.com?a=1', 'acme.com', 'https://', 7, 'https://ACME.com'])
      expect(() => parseEmbedInput(withOverrides({ origins: [o] }), off), String(o)).toThrow(/allowed sites/i)
    expect(() => parseEmbedInput(withOverrides({ origins: 'https://acme.com' }), off)).toThrow(/allowed sites/i)
  })

  it('drops repeated origins', () => {
    expect(parseEmbedInput(withOverrides({ origins: ['https://acme.com', 'https://acme.com'] }), off).origins).toEqual(['https://acme.com'])
  })

  it('rejects a relative or empty folder', () => {
    expect(() => parseEmbedInput(withOverrides({ folder: 'docs' }), off)).toThrow(/folder/)
    expect(() => parseEmbedInput(withOverrides({ folder: '../docs' }), off)).toThrow(/folder/)
    expect(() => parseEmbedInput(withOverrides({ folder: '' }), off)).toThrow(/folder/)
    expect(() => parseEmbedInput(withOverrides({ folder: undefined }), off)).toThrow(/folder/)
  })

  it('takes dailyCapUsd by the parseSpendCap rules', () => {
    expect(() => parseEmbedInput(withOverrides({ dailyCapUsd: 0 }), off)).toThrow(/daily spend cap/)
    expect(() => parseEmbedInput(withOverrides({ dailyCapUsd: 10_001 }), off)).toThrow(/daily spend cap/)
    expect(() => parseEmbedInput(withOverrides({ dailyCapUsd: undefined }), off)).toThrow(/daily spend cap/)
    expect(parseEmbedInput(withOverrides({ dailyCapUsd: '12.345' }), off).dailyCapUsd).toBe(12.35)
  })

  it('rejects a bad visitorDailyCapUsd', () => {
    expect(() => parseEmbedInput(withOverrides({ visitorDailyCapUsd: 0 }), off)).toThrow(/per-visitor daily cap/)
  })

  it('fills the visitor limits when absent', () => {
    const { visitorDailyCapUsd: _c, visitorDailyMessages: _m, ...rest } = valid
    const out = parseEmbedInput(rest, off)
    expect(out.visitorDailyCapUsd).toBe(0.5)
    expect(out.visitorDailyMessages).toBe(30)
  })

  it('rejects a non-integer or non-positive visitorDailyMessages', () => {
    for (const v of [0, -1, 1.5, 'x', 100_001])
      expect(() => parseEmbedInput(withOverrides({ visitorDailyMessages: v }), off), String(v)).toThrow(/number of messages/)
  })

  it('rejects a color that is not #rrggbb', () => {
    for (const c of ['red', '#fff', '#12345g', '1a2b3c', '#1a2b3c4d'])
      expect(() => parseEmbedInput(withOverrides({ color: c }), off), c).toThrow(/color/)
  })

  it('leaves out blank optional text and trims the rest', () => {
    const out = parseEmbedInput(withOverrides({ greeting: '  ', title: ' Hi ', color: '' }), off)
    expect(out).not.toHaveProperty('greeting')
    expect(out).not.toHaveProperty('color')
    expect(out.title).toBe('Hi')
  })

  it('requires name and agent, and a boolean enabled', () => {
    expect(() => parseEmbedInput(withOverrides({ name: ' ' }), off)).toThrow(/name/)
    expect(() => parseEmbedInput(withOverrides({ agent: '' }), off)).toThrow(/agent/)
    expect(() => parseEmbedInput(withOverrides({ enabled: 'yes' }), off)).toThrow(/On must be/)
    expect(parseEmbedInput(withOverrides({ enabled: undefined }), off).enabled).toBe(true)
  })

  it('rejects input that is not an object', () => {
    for (const raw of [null, 'x', 3, [], undefined]) expect(() => parseEmbedInput(raw, off)).toThrow(/embed/)
  })

  it('ignores fields it does not own', () => {
    const out = parseEmbedInput({ ...valid, id: 'x', publicKey: 'pk_x', createdAt: 1, agentMissing: true }, off)
    expect(out).toEqual(valid)
  })
})

describe('keys and ids', () => {
  it('checks a public key', () => {
    expect(isPublicKey('pk_' + 'a'.repeat(22))).toBe(true)
    expect(isPublicKey('pk_' + 'a-_Z9'.repeat(4) + 'ab')).toBe(true)
    expect(isPublicKey('pk_' + 'a'.repeat(21))).toBe(false)
    expect(isPublicKey('pk_' + 'a'.repeat(23))).toBe(false)
    expect(isPublicKey('a'.repeat(22))).toBe(false)
    expect(isPublicKey('pk_' + '!'.repeat(22))).toBe(false)
    expect(isPublicKey(5)).toBe(false)
  })

  it('checks a visitor id', () => {
    expect(isVisitorId('a'.repeat(22))).toBe(true)
    expect(isVisitorId('a'.repeat(21))).toBe(false)
    expect(isVisitorId('a'.repeat(21) + '/')).toBe(false)
    expect(isVisitorId(null)).toBe(false)
  })

  it('shows only the first 4 chars', () => {
    expect(shortId('abcdef')).toBe('abcd')
    expect(shortId('ab')).toBe('ab')
  })
})

describe('constants', () => {
  it('carries the defaults and the visitor copy', () => {
    expect(EMBED_DEFAULTS.visitorDailyCapUsd).toBe(0.5)
    expect(EMBED_DEFAULTS.idleMs).toBe(30 * 86_400_000)
    expect(EMBED_COPY.cap).toBe("The assistant isn't available right now. Please try again later.")
    expect(EMBED_COPY.busy).toBe("We're busy right now, please try again in a minute.")
    expect(EMBED_COPY.timeout).toBe('Sorry, that took too long.')
    expect(EMBED_COPY.error).toBe('Sorry, something went wrong. Please try again.')
    expect(EMBED_COPY.humanAsked).toBe("We've let the team know.")
    expect(EMBED_COPY.denied).toBe('Not available here')
  })
})

describe('embedScriptTag', () => {
  it('is the one line the owner pastes into their page', () => {
    expect(embedScriptTag('https://zumi.example.com', 'pk_abcdefghijklmnopqrstuv')).toBe(
      '<script src="https://zumi.example.com/embed.js" data-embed="pk_abcdefghijklmnopqrstuv" async></script>'
    )
  })
})

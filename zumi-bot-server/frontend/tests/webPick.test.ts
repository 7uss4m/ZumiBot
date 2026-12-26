import { afterEach, describe, expect, it, vi } from 'vitest'
import { WEB_PICK_V, checkWebPickElement, cleanBrowserName, parseWebPickCode } from '@zumibot/shared/webPick'
import { openPanel, pairWith } from '../src/net/webPick'
import {
  armFor,
  browserName,
  cropOf,
  draftPick,
  maskUrls,
  newerShell,
  sentText,
  serverPattern,
  toElement,
  type DraftPick
} from '../src/state/webPick'

const SECRET = 'a'.repeat(43)
const page = (html: string) => ({ tag: 'button', className: 'cta', selectors: ['#go'], html })
const draft = (o: Partial<DraftPick> = {}): DraftPick => ({
  key: 'k',
  role: 'target',
  got: {
    page: 'https://bank.test/account',
    box: { x: 0, y: 0, width: 10, height: 10, scrollX: 0, scrollY: 0, viewportWidth: 100, viewportHeight: 100 },
    part: { x: 0, y: 0, width: 10, height: 10 },
    shotWidth: 100,
    style: { color: 'red', opacity: '' },
    withText: page('<button>Pay</button>'),
    noText: page('<button>…</button>')
  },
  shot: 'data:image/png;base64,QUJD',
  picture: true,
  text: true,
  ...o
})

describe('pair code', () => {
  it('takes https, and plain http only for this computer', () => {
    expect(parseWebPickCode(` https://zumi.test#${SECRET}\n`)).toEqual({ origin: 'https://zumi.test', secret: SECRET })
    expect(parseWebPickCode(`http://127.0.0.1:4711#${SECRET}`)?.origin).toBe('http://127.0.0.1:4711')
    for (const bad of [
      `http://zumi.test#${SECRET}`,
      `http://127.0.0.1.evil.test#${SECRET}`,
      `https://a@zumi.test#${SECRET}`,
      `https://zumi.test/x#${SECRET}`,
      `javascript:alert(1)#${SECRET}`,
      'https://zumi.test#short',
      'https://zumi.test',
      ''
    ])
      expect(parseWebPickCode(bad), bad).toBeNull()
  })
  it('asks Chrome for that one server only', () => {
    expect(serverPattern('http://127.0.0.1:4711')).toBe('http://127.0.0.1/*')
    expect(serverPattern('https://zumi.test')).toBe('https://zumi.test/*')
  })
  it('names the browser', () => {
    expect(browserName('Mozilla/5.0 (X11; Linux x86_64) Chrome/159.0 Safari/537.36')).toBe('Chrome on Linux')
    expect(browserName('Mozilla/5.0 (Windows NT 10.0) Chrome/159.0 Safari/537.36 Edg/159.0')).toBe('Edge on Windows')
    expect(cleanBrowserName(' \n\u0007 ')).toBe('Chrome')
  })
})

describe('what is sent', () => {
  it('follows the Words and Picture switches, and the fold shows the same', () => {
    expect(toElement(draft())).toMatchObject({ html: '<button>Pay</button>', image: 'QUJD' })
    const bare = draft({ text: false, picture: false })
    expect(toElement(bare)).toMatchObject({ html: '<button>…</button>', image: null })
    expect(sentText(bare)).not.toContain('Pay')
    expect(sentText(draft())).toContain('Pay')
  })
  it('is an element the server takes, and nothing more', () => {
    const e = toElement(draft(), 'reference')
    expect(e.role).toBe('reference')
    expect(checkWebPickElement(JSON.parse(JSON.stringify(e)))).toEqual(e)
    expect(checkWebPickElement({ ...e, cwd: '/etc' })).toBeNull()
  })
  it('comes from the shell only in its own shape, with a picture that is one', () => {
    expect(draftPick(JSON.parse(JSON.stringify(draft({ role: 'reference' }))))).toEqual(draft())
    expect(draftPick(draft({ shot: 'https://evil.test/x.png' }))?.shot).toBeNull()
    for (const bad of [null, {}, { key: 'k' }, { ...draft(), got: { page: 'x', style: {} } }]) expect(draftPick(bad)).toBeNull()
  })
  it('masks addresses inside styles', () => {
    expect(maskUrls('url("https://x.test/a.png?sig=S)x") no-repeat, url(b.png)')).toBe('url(…) no-repeat, url(…)')
  })
  it('crops by the capture’s own scale', () => {
    expect(cropOf({ x: 10, y: 20, width: 30, height: 40 }, 500, 1000)).toEqual({
      from: { x: 20, y: 40, width: 60, height: 80 },
      width: 30,
      height: 40
    })
  })
})

describe('the toolbar click', () => {
  it('counts only when fresh and in this window', () => {
    const arm = { tabId: 3, windowId: 1, at: 1000, now: false }
    expect(armFor(arm, 1, 2000)).toEqual(arm)
    expect(armFor(arm, 2, 2000)).toBeNull()
    expect(armFor(arm, 1, 7000)).toBeNull()
    expect(armFor(undefined, 1, 0)).toBeNull()
  })
})

describe('newerShell', () => {
  it('offers a different build of the same or a later version', () => {
    expect(newerShell('0.9.0 (aaa)', '0.9.1 (bbb)')).toBe('0.9.1 (bbb)')
    expect(newerShell('0.9.0 (aaa)', '0.9.0 (bbb)')).toBe('0.9.0 (bbb)')
  })
  it('stays quiet when only the release number moved', () => {
    expect(newerShell('0.9.0 (aaa)', '0.9.1 (aaa)')).toBeNull()
  })
  it('never offers an older server’s copy', () => {
    expect(newerShell('0.10.0 (aaa)', '0.9.1 (bbb)')).toBeNull()
  })
  it.each([undefined, null, 7, '', '0.9.1', 'x (bbb)'])('ignores %j from the server', (theirs) => {
    expect(newerShell('0.9.0 (aaa)', theirs)).toBeNull()
  })
  it('stays quiet when it does not know its own build', () => {
    expect(newerShell(undefined, '0.9.1 (bbb)')).toBeNull()
  })
})

describe('calls', () => {
  afterEach(() => vi.unstubAllGlobals())
  const server = { origin: 'https://zumi.test', token: 't' }
  const answer = (status: number, body: unknown) => {
    const f = vi.fn(async () => new Response(JSON.stringify(body), { status }))
    vi.stubGlobal('fetch', f)
    return f
  }
  it.each([
    [401, 'revoked'],
    [404, 'version'],
    [409, 'version'],
    [429, 'busy'],
    [500, 'refused'],
    [502, 'unreachable']
  ])('reads %i as %s', async (status, kind) => {
    answer(status, {})
    await expect(openPanel(server)).rejects.toMatchObject({ kind })
  })
  it('sends the token without cookies and follows no redirect', async () => {
    const f = answer(200, { v: WEB_PICK_V, code: 'c' })
    await openPanel(server)
    expect(f).toHaveBeenCalledWith(
      'https://zumi.test/api/webpick/open',
      expect.objectContaining({ credentials: 'omit', redirect: 'error', headers: expect.objectContaining({ Authorization: 'Bearer t' }) })
    )
  })
  it('says a refused code is used up, not that the browser was removed', async () => {
    answer(401, {})
    await expect(pairWith('https://zumi.test', SECRET, 'Chrome')).rejects.toMatchObject({ kind: 'refused' })
  })
})

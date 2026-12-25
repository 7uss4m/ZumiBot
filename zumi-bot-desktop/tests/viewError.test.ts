import { describe, expect, it } from 'vitest'
import { helpUrl, loadFailure, localFailure, pageGone } from '../src/main/viewError'

describe('error page copy', () => {
  it('turns Chromium net errors into a plain cause and one next step, keeping the raw text for Details', () => {
    const e = loadFailure('https://zumibot.example.com', 'ERR_NAME_NOT_RESOLVED')
    expect(e).toMatchObject({ kind: 'address', title: "Can't find this server" })
    expect(e.message).toContain('zumibot.example.com')
    expect(e.message).not.toContain('ERR_')
    expect(e.detail).toContain('ERR_NAME_NOT_RESOLVED')
  })

  it.each([
    ['ERR_CONNECTION_REFUSED', 'refused'],
    ['ERR_CONNECTION_TIMED_OUT', 'timeout'],
    ['ERR_INTERNET_DISCONNECTED', 'offline'],
    ['ERR_CERT_AUTHORITY_INVALID', 'certificate'],
    ['ERR_SOMETHING_NEW', 'other']
  ])('%s reads as %s', (code, kind) => {
    const e = loadFailure('https://a.example', code)
    expect(e.kind).toBe(kind)
    expect(e.title + e.message).not.toContain('ERR_')
  })

  it('offers another port when the local port is taken', () => {
    expect(localFailure('listen EADDRINUSE', 4318, true)).toMatchObject({ kind: 'port', port: 4318, title: 'Port 4318 is already in use' })
    expect(localFailure('boom', 4318, false)).toMatchObject({ kind: 'local', port: null, detail: 'boom' })
  })

  it('offers to stop the other server when one uses the data folder', () => {
    const busy = 'Failed: Another ZumiBot server is using /data'
    const e = localFailure(busy, 4318, false)
    expect(e).toMatchObject({ kind: 'inUse', port: null, detail: busy, title: 'ZumiBot is already running on this computer' })
    expect(e.message).toContain('cut off')
    expect(localFailure(`${busy} and could not be stopped: no permission`, 4318, false)).toMatchObject({
      kind: 'inUse',
      title: "The other server couldn't be stopped"
    })
  })

  it('names a crashed page plainly', () => {
    expect(pageGone('crashed')).toMatchObject({ kind: 'crashed', detail: 'The page stopped unexpectedly (crashed).' })
  })

  it('opens only fixed guide pages, by topic', () => {
    expect(helpUrl('connect')).toBe('https://docs.zumibot.run/desktop/local-vs-server/')
    expect(helpUrl('troubleshoot')).toMatch(/^https:\/\/docs\.zumibot\.run\//)
    expect(helpUrl('sync')).toBe('https://docs.zumibot.run/desktop/sync/')
    for (const bad of ['https://evil.example', 'toString', '__proto__', 1, null]) expect(helpUrl(bad)).toBeNull()
  })
})

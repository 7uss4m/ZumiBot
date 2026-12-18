import { describe, expect, it } from 'vitest'
import { claudeRunEnv, withLoopbackNoProxy } from '../../src/core/chat/runEnv'

describe('withLoopbackNoProxy', () => {
  it('leaves an env without a proxy as it is', () => {
    const env = { PATH: '/bin' }
    expect(withLoopbackNoProxy(env)).toBe(env)
  })

  it('adds the loopback to both spellings when a proxy is set', () => {
    expect(withLoopbackNoProxy({ HTTPS_PROXY: 'http://proxy:3128' })).toMatchObject({ NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' })
  })

  it("keeps each spelling's own hosts, else the other's", () => {
    expect(withLoopbackNoProxy({ http_proxy: 'http://p', NO_PROXY: 'corp.example,localhost' })).toMatchObject({
      NO_PROXY: 'corp.example,localhost,127.0.0.1',
      no_proxy: 'corp.example,localhost,127.0.0.1'
    })
    expect(withLoopbackNoProxy({ ALL_PROXY: 'socks5://p', NO_PROXY: 'a', no_proxy: 'b' })).toMatchObject({
      NO_PROXY: 'a,127.0.0.1',
      no_proxy: 'b,127.0.0.1'
    })
  })

  it('never adds the loopback twice', () => {
    expect(withLoopbackNoProxy({ HTTP_PROXY: 'http://p', NO_PROXY: 'x, 127.0.0.1', no_proxy: '127.0.0.1' })).toMatchObject({
      NO_PROXY: 'x, 127.0.0.1',
      no_proxy: '127.0.0.1'
    })
  })

  it('applies to every Claude run env', () => {
    expect(claudeRunEnv({ HTTPS_PROXY: 'http://p' }).NO_PROXY).toBe('127.0.0.1')
    expect(claudeRunEnv({}).NO_PROXY).toBeUndefined()
  })
})

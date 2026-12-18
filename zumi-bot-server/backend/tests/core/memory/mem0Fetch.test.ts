import { describe, expect, it, vi } from 'vitest'
import { mem0Fetch, readableFailure, retryable } from '../../../src/core/memory/mem0Fetch'

// What Node's fetch (undici) throws: a bare "fetch failed" with the socket error as its cause.
const netError = (code: string, message = `${code} happened`): TypeError => {
  const cause = Object.assign(new Error(message), { code })
  return new TypeError('fetch failed', { cause })
}
const ok = (): Response => new Response('{}', { status: 200 })
const noSleep = async (): Promise<void> => {}

describe('retryable', () => {
  it('retries any network failure of a read', () => {
    expect(retryable(netError('ECONNRESET'), true)).toBe(true)
    expect(retryable(netError('UND_ERR_SOCKET'), true)).toBe(true)
  })
  it('retries a write only when the connection never opened', () => {
    expect(retryable(netError('UND_ERR_CONNECT_TIMEOUT'), false)).toBe(true)
    expect(retryable(netError('ENOTFOUND'), false)).toBe(true)
    expect(retryable(netError('ECONNRESET'), false)).toBe(false)
  })
  it('never retries an abort, a timeout of the caller or a plain error', () => {
    expect(retryable(new DOMException('timed out', 'TimeoutError'), true)).toBe(false)
    expect(retryable(new Error('Mem0 search failed (HTTP 500)'), true)).toBe(false)
  })
})

describe('readableFailure', () => {
  it('names the cause instead of "fetch failed"', () => {
    expect(readableFailure(netError('UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error')).message).toBe(
      'Mem0 server unreachable (UND_ERR_CONNECT_TIMEOUT): Connect Timeout Error'
    )
  })
  it('keeps other errors as they are', () => {
    const e = new Error('Mem0 add failed (HTTP 401)')
    expect(readableFailure(e)).toBe(e)
  })
})

describe('mem0Fetch', () => {
  it('a read succeeds on the third try after two dropped connections', async () => {
    const f = vi.fn<typeof fetch>().mockRejectedValueOnce(netError('ECONNRESET')).mockRejectedValueOnce(netError('ECONNRESET')).mockResolvedValue(ok())
    const sleep = vi.fn(async (_ms: number): Promise<void> => {})
    const res = await mem0Fetch({ fetch: f, sleep })('https://m/search', { method: 'POST', idempotent: true })
    expect(res.status).toBe(200)
    expect(f).toHaveBeenCalledTimes(3)
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([500, 1500])
    // The flag is the bridge's own: it never reaches fetch.
    expect(f.mock.calls[0]![1]).not.toHaveProperty('idempotent')
  })
  it('gives up after three tries with the readable error', async () => {
    const f = vi.fn<typeof fetch>().mockRejectedValue(netError('ECONNRESET', 'socket hang up'))
    await expect(mem0Fetch({ fetch: f, sleep: noSleep })('https://m/memories', { method: 'GET' })).rejects.toThrow(
      'Mem0 server unreachable (ECONNRESET): socket hang up'
    )
    expect(f).toHaveBeenCalledTimes(3)
  })
  it('does not send a write again after the connection was open, so nothing is saved twice', async () => {
    const f = vi.fn<typeof fetch>().mockRejectedValue(netError('ECONNRESET'))
    await expect(mem0Fetch({ fetch: f, sleep: noSleep })('https://m/memories', { method: 'POST' })).rejects.toThrow(/ECONNRESET/)
    expect(f).toHaveBeenCalledTimes(1)
  })
  it('sends a write again when the connect timed out', async () => {
    const f = vi.fn<typeof fetch>().mockRejectedValueOnce(netError('UND_ERR_CONNECT_TIMEOUT')).mockResolvedValue(ok())
    expect((await mem0Fetch({ fetch: f, sleep: noSleep })('https://m/memories', { method: 'POST' })).status).toBe(200)
    expect(f).toHaveBeenCalledTimes(2)
  })
  it('stops once the caller’s signal has fired', async () => {
    const ctl = new AbortController()
    const f = vi.fn<typeof fetch>().mockRejectedValue(netError('ECONNRESET'))
    const sleep = async (): Promise<void> => ctl.abort()
    await expect(mem0Fetch({ fetch: f, sleep })('https://m/x', { method: 'GET', signal: ctl.signal })).rejects.toThrow(/ECONNRESET/)
    expect(f).toHaveBeenCalledTimes(1)
  })
})

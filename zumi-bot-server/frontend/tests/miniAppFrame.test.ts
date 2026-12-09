import { describe, expect, it, vi } from 'vitest'
import { compileMiniAppSource, createMiniAppPortSession, frameLoadMessage } from '../src/state/miniAppFrame'
import { MINIAPP_CHANNEL } from '../src/state/miniAppSandbox'

function makeFakePort() {
  const posted: unknown[] = []
  const port = {
    onmessage: null as ((ev: MessageEvent) => void) | null,
    postMessage: vi.fn((msg: unknown) => {
      posted.push(msg)
    }),
    start: vi.fn(),
    close: vi.fn(),
    posted
  }
  return port
}

describe('miniAppFrame helpers', () => {
  it('validates zumi:init handshake, pushes theme updates, forwards port messages, and tears down cleanly', () => {
    const iframeWin = { tag: 'iframe-window' }
    const otherWin = { tag: 'other-window' }
    const onMessage = vi.fn()
    let dark = false
    const session = createMiniAppPortSession({
      probeTheme: () => ({ dark, tokens: { '--bg': dark ? '#111' : '#fff' } }),
      onMessage
    })

    const port1 = makeFakePort()
    // Wrong source window or wrong nonce/type is ignored
    session.handleInit(
      { source: otherWin, data: { channel: MINIAPP_CHANNEL, nonce: 'n1', type: 'zumi:init' }, ports: [port1 as unknown as MessagePort] },
      iframeWin,
      'n1'
    )
    expect(port1.start).not.toHaveBeenCalled()

    session.handleInit(
      {
        source: iframeWin,
        data: { channel: MINIAPP_CHANNEL, nonce: 'wrong', type: 'zumi:init' },
        ports: [port1 as unknown as MessagePort]
      },
      iframeWin,
      'n1'
    )
    expect(port1.start).not.toHaveBeenCalled()

    // Valid handshake binds port, starts it, and posts initial theme
    session.handleInit(
      { source: iframeWin, data: { channel: MINIAPP_CHANNEL, nonce: 'n1', type: 'zumi:init' }, ports: [port1 as unknown as MessagePort] },
      iframeWin,
      'n1'
    )
    expect(port1.start).toHaveBeenCalledTimes(1)
    expect(port1.posted).toEqual([{ channel: MINIAPP_CHANNEL, nonce: 'n1', type: 'zumi:theme', dark: false, tokens: { '--bg': '#fff' } }])

    // Duplicate init for same nonce is ignored
    const dupPort = makeFakePort()
    session.handleInit(
      { source: iframeWin, data: { channel: MINIAPP_CHANNEL, nonce: 'n1', type: 'zumi:init' }, ports: [dupPort as unknown as MessagePort] },
      iframeWin,
      'n1'
    )
    expect(dupPort.start).not.toHaveBeenCalled()

    // Port messages route to onMessage with bound nonce
    port1.onmessage?.({ data: { type: 'resize', height: 220 } } as MessageEvent)
    expect(onMessage).toHaveBeenCalledWith('n1', { type: 'resize', height: 220 })

    // pushTheme and post only send when nonce matches
    dark = true
    session.pushTheme('wrong')
    expect(port1.posted).toHaveLength(1)
    session.pushTheme('n1')
    expect(port1.posted).toHaveLength(2)
    expect(port1.posted[1]).toEqual({ channel: MINIAPP_CHANNEL, nonce: 'n1', type: 'zumi:theme', dark: true, tokens: { '--bg': '#111' } })

    session.post('wrong', { hello: 1 })
    session.post('n1', { hello: 2 })
    expect(port1.posted).toHaveLength(3)
    expect(port1.posted[2]).toEqual({ hello: 2 })

    // New nonce replaces and closes old port
    const port2 = makeFakePort()
    session.handleInit(
      { source: iframeWin, data: { channel: MINIAPP_CHANNEL, nonce: 'n2', type: 'zumi:init' }, ports: [port2 as unknown as MessagePort] },
      iframeWin,
      'n2'
    )
    expect(port1.close).toHaveBeenCalledTimes(1)
    expect(port1.onmessage).toBeNull()
    expect(port2.start).toHaveBeenCalledTimes(1)

    // close tears down active port
    session.close()
    expect(port2.close).toHaveBeenCalledTimes(1)
    expect(port2.onmessage).toBeNull()
  })

  it('normalizes JSX/TSX compile results and runtime load errors', async () => {
    const ok = await compileMiniAppSource('jsx', 'export default () => null', 'k1', {
      compileJsx: async () => ({ ok: true, compiled: 'exports.default = () => null' }),
      loadRuntime: async () => '/*react*/'
    })
    expect(ok).toEqual({ key: 'k1', compiled: 'exports.default = () => null', runtime: '/*react*/', error: null })

    const syntaxErr = await compileMiniAppSource('tsx', 'bad', 'k2', {
      compileJsx: async () => ({ ok: false, error: 'Syntax error' }),
      loadRuntime: async () => '/*react*/'
    })
    expect(syntaxErr).toEqual({ key: 'k2', compiled: '', runtime: '', error: 'Syntax error' })

    const loadErr = await compileMiniAppSource('jsx', 'export default () => null', 'k3', {
      compileJsx: async () => ({ ok: true, compiled: '' }),
      loadRuntime: async () => {
        throw new Error('runtime 404')
      }
    })
    expect(loadErr).toEqual({ key: 'k3', compiled: '', runtime: '', error: 'runtime 404' })
  })
})

describe('frameLoadMessage', () => {
  const win = { tag: 'iframe-window' }
  const ready = { channel: MINIAPP_CHANNEL, type: 'zumi:frame-ready' }
  it("answers the frame page's ready message with the widget document", () => {
    expect(frameLoadMessage({ source: win, data: ready }, win, '<p>hi</p>')).toEqual({
      channel: MINIAPP_CHANNEL,
      type: 'zumi:load',
      html: '<p>hi</p>'
    })
  })
  it('ignores other windows, other messages, and a frame with nothing to load', () => {
    expect(frameLoadMessage({ source: { tag: 'other' }, data: ready }, win, '<p/>')).toBeNull()
    expect(frameLoadMessage({ source: win, data: { ...ready, type: 'zumi:init' } }, win, '<p/>')).toBeNull()
    expect(frameLoadMessage({ source: win, data: { ...ready, channel: 'x' } }, win, '<p/>')).toBeNull()
    expect(frameLoadMessage({ source: win, data: 'zumi:frame-ready' }, win, '<p/>')).toBeNull()
    expect(frameLoadMessage({ source: win, data: ready }, null, '<p/>')).toBeNull()
    expect(frameLoadMessage({ source: win, data: ready }, win, null)).toBeNull()
  })
})

import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { compileMiniAppJsx, loadReactRuntime } from '../src/net/miniAppRuntime'
import { buildMiniAppSrcDoc, GESTURE_WINDOW_MS, MINIAPP_CHANNEL } from '../src/state/miniAppSandbox'

function extractScriptBodies(html: string): string[] {
  const bodies: string[] = []
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    bodies.push(match[1] ?? '')
  }
  return bodies
}

describe('miniAppSandbox', () => {
  it('exposes expected channel and gesture window constants', () => {
    expect(MINIAPP_CHANNEL).toBe('zumibot-miniapp')
    expect(GESTURE_WINDOW_MS).toBe(1000)
  })

  it('builds HTML srcdoc with closed CSP, theme CSS tokens, bridge script, and no external URLs', () => {
    const doc = buildMiniAppSrcDoc({
      format: 'html',
      code: '<div id="app">Hello</div><script>window.__ran = true;</script>',
      nonce: 'nonce-123',
      tokens: {
        '--bg': '#13161c',
        '--fg': '#eef2f8',
        '--accent': '#2f6bf0'
      },
      dark: true
    })

    expect(doc).toContain('<meta http-equiv="Content-Security-Policy"')
    expect(doc).toContain('<base target="_blank" />')
    expect(doc).toContain("default-src 'none'")
    expect(doc).toContain("script-src 'unsafe-inline'")
    expect(doc).toContain("style-src 'unsafe-inline'")
    expect(doc).toContain('img-src data: blob:')
    expect(doc).toContain('font-src data:')
    expect(doc).toContain("connect-src 'none'")
    expect(doc).not.toMatch(/https?:\/\//i)

    expect(doc).toContain('data-theme="dark"')
    expect(doc).toContain('--bg: #13161c;')
    expect(doc).toContain('--fg: #eef2f8;')
    expect(doc).toContain('--accent: #2f6bf0;')

    expect(doc).toContain(MINIAPP_CHANNEL)
    expect(doc).toContain('nonce-123')
    expect(doc).toContain("Object.defineProperty(window, 'zumi'")
    expect(doc).toContain('ResizeObserver')
    expect(doc).toContain('zumi:theme')
    expect(doc).toContain('zumi:init')
    expect(doc).toContain('MessageChannel')
    expect(doc).toContain('currentScript')
    expect(doc).not.toContain("window.addEventListener('message'")
    expect(doc).toContain('<div id="app">Hello</div><script>window.__ran = true;</script>')
  })

  it('sets data-theme="light" when dark is false', () => {
    const doc = buildMiniAppSrcDoc({
      format: 'html',
      code: '<p>hi</p>',
      nonce: 'n1',
      tokens: { '--bg': '#ffffff' },
      dark: false
    })

    expect(doc).toContain('data-theme="light"')
    expect(doc).toContain('--bg: #ffffff;')
  })

  it('escapes literal </script> inside injected payloads for HTML srcdoc', () => {
    const doc = buildMiniAppSrcDoc({
      format: 'html',
      code: '<p>ok</p>',
      nonce: 'evil</script><script>alert(1)//</SCRIPT>',
      tokens: { '--bg': '#000</style><script>alert(2)</script>' },
      dark: true
    })

    expect(doc).not.toContain('</script><script>alert(1)')
    expect(doc).not.toContain('</SCRIPT>')
    expect(doc).not.toContain('</style><script>alert(2)')
    expect(doc).toContain('<\\/script')
  })

  it('builds JSX/TSX srcdoc with inlined reactRuntimeSource, ErrorBoundary mount into #root, and escaped </script>', () => {
    const doc = buildMiniAppSrcDoc({
      format: 'tsx',
      code: 'exports.default = function App() { return React.createElement("div", null, "</script></SCRIPT>"); };',
      nonce: 'n-jsx',
      reactRuntimeSource: 'window.__ZUMI_REACT__ = { tag: "</script>" };',
      tokens: { '--bg': '#ffffff' },
      dark: false
    })

    expect(doc).toContain('<div id="root"></div>')
    expect(doc).toContain('ErrorBoundary')
    expect(doc).toContain('getDerivedStateFromError')
    expect(doc).toContain('window.__ZUMI_REACT__')
    expect(doc).not.toContain('new Function')
    expect(doc).not.toMatch(/<\/script>\s*<\/SCRIPT>/i)

    // Only the bridge script, runtime script, and mount script should exist (no breakout tags).
    const scripts = extractScriptBodies(doc)
    expect(scripts).toHaveLength(3)
    expect(scripts[1]).toContain('<\\/script>')
    expect(scripts[2]).toContain('<\\/script><\\/SCRIPT>')
  })

  it('executes compiled JSX/TSX mount script cleanly and renders sync errors into #root', async () => {
    const compiled = await compileMiniAppJsx(
      `import { useState } from 'react'
export default function App() {
  useState(0)
  return <div>Hello</div>
}`,
      'tsx'
    )
    expect(compiled.ok).toBe(true)
    if (!compiled.ok) return

    const doc = buildMiniAppSrcDoc({
      format: 'tsx',
      code: compiled.compiled,
      nonce: 'n-exec',
      reactRuntimeSource: '/* runtime */',
      tokens: { '--bg': '#fff' },
      dark: false
    })
    const mountScript = extractScriptBodies(doc)[2]!

    let renderedTree: unknown = null
    class FakeComponent {
      props: unknown
      state: unknown = null
      constructor(props: unknown) {
        this.props = props
      }
    }
    const children: unknown[] = []
    const rootEl = {
      replaceChildren: (...nodes: unknown[]) => {
        children.splice(0, children.length, ...nodes)
      }
    }
    const fakeRuntime = {
      React: {
        Component: FakeComponent,
        useState: (v: unknown) => [v, () => {}],
        createElement: (type: unknown, props: unknown, ...kids: unknown[]) => ({ type, props, kids })
      },
      ReactDOM: {
        createRoot: () => ({
          render: (tree: unknown) => {
            renderedTree = tree
          }
        })
      },
      jsxRuntime: {
        Fragment: Symbol.for('react.fragment'),
        jsx: (type: unknown, props: unknown) => ({ type, props }),
        jsxs: (type: unknown, props: unknown) => ({ type, props })
      }
    }

    runInNewContext(mountScript, {
      window: { __ZUMI_REACT__: fakeRuntime },
      document: {
        getElementById: (id: string) => (id === 'root' ? rootEl : null),
        createElement: () => ({ className: '', textContent: '' })
      }
    })

    const tree = renderedTree as { type: { getDerivedStateFromError?: (e: Error) => unknown }; kids: Array<{ type: () => unknown }> }
    expect(typeof tree.type.getDerivedStateFromError).toBe('function')
    expect(tree.type.getDerivedStateFromError!(new Error('boom'))).toEqual({ error: new Error('boom') })
    expect(tree.kids[0]!.type()).toEqual({ type: 'div', props: { children: 'Hello' } })

    // Synchronous error inside compiled code renders cleanly into #root
    const brokenDoc = buildMiniAppSrcDoc({
      format: 'jsx',
      code: 'throw new Error("init failed");',
      nonce: 'n-err',
      reactRuntimeSource: '',
      tokens: {},
      dark: false
    })
    const brokenChildren: Array<{ className: string; textContent: string }> = []
    runInNewContext(extractScriptBodies(brokenDoc)[2]!, {
      window: { __ZUMI_REACT__: fakeRuntime },
      document: {
        getElementById: () => ({
          replaceChildren: (...nodes: Array<{ className: string; textContent: string }>) => brokenChildren.push(...nodes)
        }),
        createElement: () => ({ className: '', textContent: '' })
      }
    })
    expect(brokenChildren).toHaveLength(1)
    expect(brokenChildren[0]!.className).toBe('zumi-miniapp-error')
    expect(brokenChildren[0]!.textContent).toContain('init failed')
  })

  it('removes bridge script node, performs zumi:init MessageChannel handshake, and routes all bridge traffic exclusively over the port', async () => {
    const doc = buildMiniAppSrcDoc({
      format: 'html',
      code: '<div id="x"></div>',
      nonce: 'secret-nonce',
      tokens: { '--bg': '#ffffff' },
      dark: false
    })

    const bridgeScript = extractScriptBodies(doc)[0]!
    const postedToParent: Array<{ msg: unknown; origin: string; transfer?: unknown[] }> = []
    const listeners = new Map<string, Array<(e: unknown) => void>>()
    const cssProps = new Map<string, string>()
    const attrs = new Map<string, string>([['data-theme', 'light']])
    let now = 10_000
    let resizeCb: (() => void) | null = null
    let removedScript = false

    const addListener = (type: string, fn: (e: unknown) => void) => {
      const list = listeners.get(type) ?? []
      list.push(fn)
      listeners.set(type, list)
    }

    const parent = {
      postMessage: (msg: unknown, origin: string, transfer?: unknown[]) => {
        postedToParent.push({ msg, origin, transfer })
      }
    }

    const docElem = {
      scrollHeight: 240,
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      style: {
        colorScheme: 'light',
        setProperty: (k: string, v: string) => cssProps.set(k, v)
      }
    }

    const scriptNode = {
      parentNode: {
        removeChild: (node: unknown) => {
          if (node === scriptNode) removedScript = true
        }
      }
    }

    const sandbox: Record<string, unknown> = {
      Date: { now: () => now },
      Map,
      Error,
      Object,
      String,
      Number,
      Boolean,
      Math,
      Promise,
      MessageChannel,
      parent,
      document: {
        currentScript: scriptNode,
        documentElement: docElem,
        body: { scrollHeight: 240 },
        readyState: 'complete',
        addEventListener: addListener
      },
      ResizeObserver: class {
        constructor(cb: () => void) {
          resizeCb = cb
        }
        observe() {}
      },
      addEventListener: addListener
    }
    sandbox.window = sandbox

    runInNewContext(bridgeScript, sandbox)

    expect(removedScript).toBe(true)
    expect(listeners.has('message')).toBe(false)
    expect(postedToParent).toHaveLength(1)
    expect(postedToParent[0]!.msg).toEqual({ channel: MINIAPP_CHANNEL, nonce: 'secret-nonce', type: 'zumi:init' })
    expect(postedToParent[0]!.origin).toBe('*')
    expect(postedToParent[0]!.transfer).toHaveLength(1)

    const hostPort = postedToParent[0]!.transfer![0] as MessagePort
    const portMessages: Array<Record<string, unknown>> = []
    const waiters: Array<() => void> = []
    hostPort.onmessage = (event) => {
      portMessages.push(event.data as Record<string, unknown>)
      while (waiters.length > 0) waiters.shift()!()
    }
    hostPort.start()

    const nextPortMessage = async (fromIndex = portMessages.length): Promise<Record<string, unknown>> => {
      while (portMessages.length <= fromIndex) {
        await new Promise<void>((resolve) => waiters.push(resolve))
      }
      return portMessages[fromIndex]!
    }

    try {
      const zumi = sandbox.zumi as {
        state: { get: (k?: string) => Promise<unknown>; set: (k: string, v: unknown) => Promise<unknown> }
        data: { get: () => Promise<unknown>; onChange: (cb: (feed: unknown) => void) => () => void }
        readFile: (path: string) => Promise<unknown>
        sendPrompt: (arg: { prompt: string; chatId?: string }) => Promise<unknown>
        runWorkflow: (arg: { workflow: string; input?: string }) => Promise<unknown>
        ask: (arg: string) => Promise<string>
      }

      // Initial ResizeObserver emits resize over the transferred MessagePort, never window.postMessage
      const resizeIdx = portMessages.length
      resizeCb?.()
      expect(await nextPortMessage(resizeIdx)).toEqual({
        channel: MINIAPP_CHANNEL,
        nonce: 'secret-nonce',
        type: 'resize',
        height: 240
      })
      expect(postedToParent).toHaveLength(1)

      // Before user gesture, gesture is false
      const req1Idx = portMessages.length
      const p1 = zumi.sendPrompt({ prompt: 'hello' })
      const req1 = await nextPortMessage(req1Idx)
      expect(req1).toMatchObject({
        channel: MINIAPP_CHANNEL,
        nonce: 'secret-nonce',
        method: 'sendPrompt',
        params: { prompt: 'hello' },
        gesture: false
      })
      expect(postedToParent).toHaveLength(1)

      // Wrong nonce response is ignored; matching response on port resolves promise
      hostPort.postMessage({ channel: MINIAPP_CHANNEL, nonce: 'wrong', id: req1.id, ok: true, result: { bad: true } })
      hostPort.postMessage({ channel: MINIAPP_CHANNEL, nonce: 'secret-nonce', id: req1.id, ok: true, result: { messageId: 'm1' } })
      await expect(p1).resolves.toEqual({ messageId: 'm1' })

      // Untrusted synthetic events and Date.now monkey-patching cannot forge gesture: true
      for (const fn of listeners.get('click') ?? []) fn({ isTrusted: false })
      for (const fn of listeners.get('pointerdown') ?? []) fn({})
      ;(sandbox.Date as { now: () => number }).now = () => 0
      const forgedIdx = portMessages.length
      void zumi.sendPrompt({ prompt: 'forged' })
      expect((await nextPortMessage(forgedIdx)).gesture).toBe(false)

      // Trigger trusted pointerdown -> gesture true within GESTURE_WINDOW_MS
      for (const fn of listeners.get('pointerdown') ?? []) fn({ isTrusted: true })
      now += 500
      const req2Idx = portMessages.length
      const p2 = zumi.runWorkflow({ workflow: 'wf-1', input: 'x' })
      const req2 = await nextPortMessage(req2Idx)
      expect(req2).toMatchObject({
        channel: MINIAPP_CHANNEL,
        nonce: 'secret-nonce',
        method: 'runWorkflow',
        params: { workflow: 'wf-1', input: 'x' },
        gesture: true
      })
      hostPort.postMessage({ channel: MINIAPP_CHANNEL, nonce: 'secret-nonce', id: req2.id, ok: false, error: 'Denied' })
      await expect(p2).rejects.toThrow('Denied')

      // After gesture window expires -> gesture false; state.* and readFile also route over port
      now += GESTURE_WINDOW_MS + 1
      const readIdx = portMessages.length
      const pRead = zumi.readFile('data.csv')
      const reqRead = await nextPortMessage(readIdx)
      expect(reqRead).toMatchObject({
        channel: MINIAPP_CHANNEL,
        nonce: 'secret-nonce',
        method: 'readFile',
        params: { path: 'data.csv' },
        gesture: false
      })
      hostPort.postMessage({
        channel: MINIAPP_CHANNEL,
        nonce: 'secret-nonce',
        id: reqRead.id,
        ok: true,
        result: { ok: true, content: 'a,b' }
      })
      await expect(pRead).resolves.toEqual({ ok: true, content: 'a,b' })

      const stateSetIdx = portMessages.length
      const pSet = zumi.state.set('count', 3)
      const reqSet = await nextPortMessage(stateSetIdx)
      expect(reqSet).toMatchObject({
        channel: MINIAPP_CHANNEL,
        nonce: 'secret-nonce',
        method: 'state.set',
        params: { key: 'count', value: 3 }
      })
      hostPort.postMessage({ channel: MINIAPP_CHANNEL, nonce: 'secret-nonce', id: reqSet.id, ok: true, result: true })
      await expect(pSet).resolves.toBe(true)

      const stateGetIdx = portMessages.length
      const pGet = zumi.state.get('count')
      const reqGet = await nextPortMessage(stateGetIdx)
      expect(reqGet).toMatchObject({
        channel: MINIAPP_CHANNEL,
        nonce: 'secret-nonce',
        method: 'state.get',
        params: { key: 'count' }
      })
      hostPort.postMessage({ channel: MINIAPP_CHANNEL, nonce: 'secret-nonce', id: reqGet.id, ok: true, result: 3 })
      await expect(pGet).resolves.toBe(3)

      // Live zumi:theme update over port mutates data-theme and :root CSS variables
      hostPort.postMessage({
        channel: MINIAPP_CHANNEL,
        nonce: 'secret-nonce',
        type: 'zumi:theme',
        dark: true,
        tokens: { '--bg': '#13161c', '--fg': '#eef2f8', 'bad-key': 'nope' }
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(attrs.get('data-theme')).toBe('dark')
      expect(cssProps.get('--bg')).toBe('#13161c')
      expect(cssProps.get('--fg')).toBe('#eef2f8')
      expect(cssProps.has('bad-key')).toBe(false)

      // zumi.data.get() and zumi.data.onChange(cb) push over port
      const dataGetIdx = portMessages.length
      const pData = zumi.data.get()
      const reqData = await nextPortMessage(dataGetIdx)
      expect(reqData).toMatchObject({
        channel: MINIAPP_CHANNEL,
        nonce: 'secret-nonce',
        method: 'data.get',
        gesture: false
      })
      hostPort.postMessage({
        channel: MINIAPP_CHANNEL,
        nonce: 'secret-nonce',
        id: reqData.id,
        ok: true,
        result: { value: { price: 42 }, updatedAt: 1234 }
      })
      await expect(pData).resolves.toEqual({ value: { price: 42 }, updatedAt: 1234 })

      const seenData: unknown[] = []
      const unsub = zumi.data.onChange((feed) => seenData.push(feed))
      hostPort.postMessage({
        channel: MINIAPP_CHANNEL,
        nonce: 'secret-nonce',
        type: 'zumi:data',
        data: { value: { price: 99 }, updatedAt: 5678 }
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(seenData).toEqual([{ value: { price: 99 }, updatedAt: 5678 }])

      unsub()
      hostPort.postMessage({
        channel: MINIAPP_CHANNEL,
        nonce: 'secret-nonce',
        type: 'zumi:data',
        data: { value: { price: 100 }, updatedAt: 9999 }
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(seenData).toHaveLength(1)

      // zumi.ask(text) sends gesture + prompt over port and resolves to string answer
      for (const fn of listeners.get('click') ?? []) fn({ isTrusted: true })
      const askIdx = portMessages.length
      const pAsk = zumi.ask('Summarize today')
      const reqAsk = await nextPortMessage(askIdx)
      expect(reqAsk).toMatchObject({
        channel: MINIAPP_CHANNEL,
        nonce: 'secret-nonce',
        method: 'ask',
        params: { prompt: 'Summarize today' },
        gesture: true
      })
      hostPort.postMessage({ channel: MINIAPP_CHANNEL, nonce: 'secret-nonce', id: reqAsk.id, ok: true, result: 'All good' })
      await expect(pAsk).resolves.toBe('All good')

      // Confirm window.parent.postMessage was never used after zumi:init
      expect(postedToParent).toHaveLength(1)
    } finally {
      hostPort.close()
    }
  })
})

describe('compileMiniAppJsx', () => {
  it('compiles valid JSX and TSX with sucrase', async () => {
    const jsxRes = await compileMiniAppJsx(
      `import { useState } from 'react'
export default function Counter() {
  const [n, setN] = useState(0)
  return <button onClick={() => setN(n + 1)}>{n}</button>
}`,
      'jsx'
    )
    expect(jsxRes.ok).toBe(true)
    if (jsxRes.ok) {
      expect(jsxRes.compiled).toContain('exports.default')
      expect(jsxRes.compiled).not.toContain('<button')
    }

    const tsxRes = await compileMiniAppJsx(
      `interface Props { label?: string }
export default function App({ label = 'Hi' }: Props) {
  const count: number = 1
  return <div>{label}: {count}</div>
}`,
      'tsx'
    )
    expect(tsxRes.ok).toBe(true)
    if (tsxRes.ok) {
      expect(tsxRes.compiled).toContain('exports.default')
      expect(tsxRes.compiled).not.toContain('interface Props')
      expect(tsxRes.compiled).not.toContain(': number')
    }
  })

  it('returns { ok: false, error } cleanly on syntax error', async () => {
    const res = await compileMiniAppJsx('export default function Broken( { return <div> }', 'tsx')
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error.length).toBeGreaterThan(0)
    }
  })
})

describe('loadReactRuntime', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('fetches /miniapp-react.js with same-origin credentials and caches in memory', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('not found', { status: 500 }))
      .mockResolvedValueOnce(new Response('window.__ZUMI_REACT__ = {};', { status: 200 }))

    vi.stubGlobal('fetch', fetchMock)

    await expect(loadReactRuntime()).rejects.toThrow()
    await expect(loadReactRuntime()).resolves.toBe('window.__ZUMI_REACT__ = {};')
    await expect(loadReactRuntime()).resolves.toBe('window.__ZUMI_REACT__ = {};')

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock).toHaveBeenCalledWith('/miniapp-react.js', { credentials: 'same-origin' })
  })
})

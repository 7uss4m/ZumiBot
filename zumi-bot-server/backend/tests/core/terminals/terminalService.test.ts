import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TERMINAL_ENDED_KEEP_MS, TERMINAL_IDLE_MS, type TerminalInfo } from '@zumibot/shared/terminals'
import {
  TerminalService,
  type PtyLike,
  type PtySpawn,
  type TerminalChat,
  type TerminalServiceDeps
} from '../../../src/core/terminals/terminalService'

class FakePty implements PtyLike {
  pid = 1
  dataCb: (d: string) => void = () => {}
  exitCb: (e: { exitCode: number; signal?: number }) => void = () => {}
  writes: string[] = []
  resizes: Array<[number, number]> = []
  kills: Array<string | undefined> = []
  onData(cb: (d: string) => void) {
    this.dataCb = cb
  }
  onExit(cb: (e: { exitCode: number; signal?: number }) => void) {
    this.exitCb = cb
  }
  write(d: string) {
    this.writes.push(d)
  }
  resize(c: number, r: number) {
    this.resizes.push([c, r])
  }
  kill(sig?: string) {
    this.kills.push(sig)
  }
  emit(d: string) {
    this.dataCb(d)
  }
  exit(code: number) {
    this.exitCb({ exitCode: code })
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const HOUR = 60 * 60 * 1000

interface Harness {
  svc: TerminalService
  ptys: FakePty[]
  spawnArgs: Array<{ file: string; args: string[]; o: Parameters<PtySpawn>[2] }>
  sent: Array<{ connId: string; event: string; payload: unknown }>
  changes: Array<{ chatId: string; info: TerminalInfo }>
  order: string[]
  clock: { t: number }
  deps: TerminalServiceDeps
  /** Connections whose send returns false (the socket is gone). */
  dead: Set<string>
  /** Connections the hub no longer has (alive() is false), whether or not a send was tried. */
  gone: Set<string>
}

function setup(
  over: Partial<TerminalServiceDeps> = {},
  chat: TerminalChat | null = { cwd: '/work/a', archived: false, refused: null }
): Harness {
  const h = {
    ptys: [] as FakePty[],
    spawnArgs: [],
    sent: [],
    changes: [],
    order: [],
    clock: { t: 1_000_000 },
    dead: new Set<string>(),
    gone: new Set<string>()
  } as unknown as Harness
  let n = 0
  const spawn: PtySpawn = (file, args, o) => {
    h.order.push('spawn')
    const p = new FakePty()
    h.ptys.push(p)
    h.spawnArgs.push({ file, args, o })
    return p
  }
  h.deps = {
    spawn: async () => spawn,
    chat: async () => chat,
    prepare: async () => {
      await sleep(1)
      h.order.push('prepare')
    },
    env: async () => ({ PATH: '/bin' }),
    shell: () => ({ file: '/bin/bash', args: ['-l'] }),
    send: (connId, event, payload) => {
      if (h.dead.has(connId)) return false
      h.sent.push({ connId, event, payload })
      return true
    },
    alive: (connId) => !h.gone.has(connId),
    changed: (chatId, info) => h.changes.push({ chatId, info }),
    enabled: () => true,
    now: () => h.clock.t,
    newId: () => `t_${String(++n).padStart(10, '0')}`,
    ...over
  }
  h.svc = new TerminalService(h.deps)
  return h
}

const outputsTo = (h: Harness, connId: string) =>
  h.sent.filter((s) => s.connId === connId && s.event === 'terminal:output').map((s) => (s.payload as { data: string }).data)

describe('TerminalService', () => {
  let logs: ReturnType<typeof vi.spyOn>[]
  beforeEach(() => {
    logs = (['log', 'error', 'warn'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('open spawns the login shell in the chat cwd', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 100, 30)
    expect(h.spawnArgs).toHaveLength(1)
    expect(h.spawnArgs[0].file).toBe('/bin/bash')
    expect(h.spawnArgs[0].args).toEqual(['-l'])
    expect(h.spawnArgs[0].o).toMatchObject({ cwd: '/work/a', name: 'xterm-256color', cols: 100, rows: 30, env: { PATH: '/bin' } })
    expect(h.order).toEqual(['prepare', 'spawn'])
    expect(info).toMatchObject({
      state: 'running',
      chatId: 'chat1',
      cwd: '/work/a',
      cols: 100,
      rows: 30,
      title: 'shell 1',
      endedBy: null,
      exitCode: null
    })
    expect(h.changes.map((c) => c.info.id)).toEqual([info.id])
    expect(h.svc.list('chat1')).toHaveLength(1)
  })

  it('the second terminal of a chat is titled shell 2', async () => {
    const h = setup()
    await h.svc.open('c1', 'chat1', 80, 24)
    const second = await h.svc.open('c1', 'chat1', 80, 24)
    expect(second.info.title).toBe('shell 2')
  })

  it('a title the shell sets becomes the tab title and announces the change', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    h.ptys[0].emit('\x1b]0;vim notes.md\x07')
    await h.svc.attach('c2', info.id) // waits for the screen to parse
    expect(h.svc.list('chat1')[0].title).toBe('vim notes.md')
    expect(h.changes.at(-1)?.info.title).toBe('vim notes.md')
  })

  it('the same title again, or one that cleans to the current title, announces nothing', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    h.ptys[0].emit('\x1b]0;vim notes.md\x07')
    await h.svc.attach('c2', info.id)
    const before = h.changes.length
    h.ptys[0].emit('\x1b]0;vim notes.md\x07')
    h.ptys[0].emit('\x1b]2;vim notes.md\x07')
    await h.svc.attach('c2', info.id)
    await sleep(300)
    expect(h.changes).toHaveLength(before)
  })

  it('a burst of titles announces at most once per 250 ms, and the last one lands', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    h.ptys[0].emit('\x1b]0;one\x07')
    await h.svc.attach('c2', info.id)
    expect(h.changes.map((c) => c.info.title)).toEqual(['shell 1', 'one'])
    for (const t of ['two', 'three', 'four']) h.ptys[0].emit(`\x1b]0;${t}\x07`)
    await h.svc.attach('c2', info.id)
    expect(h.svc.list('chat1')[0].title).toBe('four') // the record is current at once
    expect(h.changes.map((c) => c.info.title)).toEqual(['shell 1', 'one']) // the announcement waits
    await sleep(320)
    expect(h.changes.map((c) => c.info.title)).toEqual(['shell 1', 'one', 'four'])
  })

  it('a title announcement still waiting when the shell ends is not sent after it', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    h.ptys[0].emit('\x1b]0;one\x07')
    await h.svc.attach('c2', info.id)
    h.ptys[0].emit('\x1b]0;two\x07')
    await h.svc.attach('c2', info.id)
    h.ptys[0].exit(0)
    const n = h.changes.length
    await sleep(320)
    expect(h.changes).toHaveLength(n)
    expect(h.changes.at(-1)?.info).toMatchObject({ state: 'ended', title: 'two' })
  })

  describe('open refuses', () => {
    it('when terminals are turned off', async () => {
      const h = setup({ enabled: () => false })
      await expect(h.svc.open('c1', 'chat1', 80, 24)).rejects.toThrow('Terminals are turned off')
      expect(h.ptys).toHaveLength(0)
    })

    it('when the pty module cannot load', async () => {
      const h = setup({ spawn: async () => ({ error: 'no binary' }) })
      await expect(h.svc.open('c1', 'chat1', 80, 24)).rejects.toThrow('Terminals are unavailable on this server')
    })

    it('when the chat is gone', async () => {
      const h = setup({}, null)
      await expect(h.svc.open('c1', 'chat1', 80, 24)).rejects.toThrow('Chat not found')
    })

    it('when the chat is refused, with its reason', async () => {
      const h = setup({}, { cwd: '/w', archived: false, refused: 'Workflow chats have no terminal' })
      await expect(h.svc.open('c1', 'chat1', 80, 24)).rejects.toThrow('Workflow chats have no terminal')
    })

    it('before preparing the chat', async () => {
      const prepare = vi.fn(async () => {})
      const h = setup({ enabled: () => false, prepare })
      await expect(h.svc.open('c1', 'chat1', 80, 24)).rejects.toThrow()
      expect(prepare).not.toHaveBeenCalled()
    })

    it('at six running, but ended ones do not count', async () => {
      const h = setup()
      for (let i = 0; i < 6; i++) await h.svc.open('c1', 'chat1', 80, 24)
      await expect(h.svc.open('c1', 'chat1', 80, 24)).rejects.toThrow('At most 6 terminals per chat')
      // another chat is unaffected
      await h.svc.open('c1', 'chat2', 80, 24)
      h.ptys[0].exit(0)
      await expect(h.svc.open('c1', 'chat1', 80, 24)).resolves.toBeTruthy()
    })

    it('six opens at once still stop at six', async () => {
      const h = setup()
      const results = await Promise.allSettled(Array.from({ length: 8 }, () => h.svc.open('c1', 'chat1', 80, 24)))
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(6)
      expect(h.svc.runningCount()).toBe(6)
    })
  })

  describe('an end during a slow open', () => {
    function slowPrepare() {
      let release!: () => void
      const gate = new Promise<void>((r) => (release = r))
      return { release, prepare: async () => gate }
    }

    it('endAll during prepare leaves no shell', async () => {
      const { release, prepare } = slowPrepare()
      const h = setup({ prepare })
      const opening = h.svc.open('c1', 'chat1', 80, 24)
      const settled = expect(opening).rejects.toThrow('closed before it started')
      await sleep(5)
      expect(h.svc.endAll('shutdown')).toBe(0)
      release()
      await settled
      expect(h.ptys).toHaveLength(0)
      expect(h.svc.runningCount()).toBe(0)
      expect(h.svc.list('chat1')).toEqual([])
    })

    it('endChat during prepare leaves no shell, and another chat is unaffected', async () => {
      const { release, prepare } = slowPrepare()
      const h = setup({ prepare })
      const a = h.svc.open('c1', 'chat1', 80, 24)
      const b = h.svc.open('c1', 'chat2', 80, 24)
      const settledA = expect(a).rejects.toThrow('closed before it started')
      await sleep(5)
      h.svc.endChat('chat1', 'remove')
      release()
      await settledA
      await b
      expect(h.svc.list('chat1')).toEqual([])
      expect(h.svc.runningByChat()).toEqual({ chat2: 1 })
    })

    it('turning terminals off during prepare leaves no shell', async () => {
      const { release, prepare } = slowPrepare()
      let on = true
      const h = setup({ prepare, enabled: () => on })
      const opening = h.svc.open('c1', 'chat1', 80, 24)
      const settled = expect(opening).rejects.toThrow('Terminals are turned off')
      await sleep(5)
      on = false
      release()
      await settled
      expect(h.ptys).toHaveLength(0)
    })

    it('a chat that is gone after prepare is Chat not found, not a fallback to the old read', async () => {
      let calls = 0
      const h = setup({ chat: async () => (++calls === 1 ? { cwd: '/w', archived: false, refused: null } : null) })
      await expect(h.svc.open('c1', 'chat1', 80, 24)).rejects.toThrow('Chat not found')
      expect(h.ptys).toHaveLength(0)
    })
  })

  it('availability reports loader, switch and reason', async () => {
    expect(await setup().svc.availability()).toEqual({ available: true, enabled: true, reason: null })
    const h = setup({ spawn: async () => ({ error: 'node-pty is not installed' }), enabled: () => false })
    expect(await h.svc.availability()).toEqual({ available: false, enabled: false, reason: 'node-pty is not installed' })
  })

  it('output goes only to watchers, batched', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    await h.svc.attach('c2', info.id)
    h.ptys[0].emit('a')
    h.ptys[0].emit('b')
    expect(h.sent.filter((s) => s.event === 'terminal:output')).toHaveLength(0)
    await sleep(40)
    expect(outputsTo(h, 'c1')).toEqual(['ab'])
    expect(outputsTo(h, 'c2')).toEqual(['ab'])
    expect(outputsTo(h, 'c3')).toEqual([])
    expect(h.sent.find((s) => s.event === 'terminal:output')?.payload).toEqual({ id: info.id, data: 'ab' })
  })

  it('a slow watcher is dropped and told to reattach', async () => {
    const h = setup()
    const { info } = await h.svc.open('a', 'chat1', 80, 24)
    await h.svc.attach('b', info.id)
    // 1: the socket is gone, so the watcher is removed (nothing more is sent to it)
    h.dead.add('a')
    h.ptys[0].emit('x')
    await sleep(40)
    expect(outputsTo(h, 'b')).toEqual(['x'])
    h.dead.delete('a')
    h.ptys[0].emit('y')
    await sleep(40)
    expect(outputsTo(h, 'a')).toEqual([])
    expect(outputsTo(h, 'b')).toEqual(['x', 'y'])
    // 2: more than 1 MiB pending for one watcher in a batch: dropped, told to reattach; others unaffected
    await h.svc.attach('a', info.id)
    h.sent.length = 0
    h.ptys[0].emit('z'.repeat(1024 * 1024))
    h.ptys[0].emit('!')
    await sleep(40)
    expect(h.sent.filter((s) => s.event === 'terminal:reattach')).toHaveLength(2) // a and b both overflowed (same batch)
    h.sent.length = 0
    await h.svc.attach('b', info.id) // b came back
    h.ptys[0].emit('ok')
    await sleep(40)
    expect(outputsTo(h, 'b')).toEqual(['ok'])
    expect(outputsTo(h, 'a')).toEqual([])
  })

  it('attach returns the screen snapshot', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    h.ptys[0].emit('hi')
    const a = await h.svc.attach('c2', info.id)
    expect(a.snapshot).toContain('hi')
    expect(a.info.id).toBe(info.id)
  })

  it('attaching again as an existing watcher does not draw its queued batch twice', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    h.ptys[0].emit('queued')
    const a = await h.svc.attach('c1', info.id)
    await sleep(40)
    expect(a.snapshot).toContain('queued')
    expect(outputsTo(h, 'c1')).toEqual([])
  })

  it('attach to an unknown id throws', async () => {
    await expect(setup().svc.attach('c1', 't_0000000000')).rejects.toThrow('Terminal not found')
  })

  it('detach and dropConnection remove a watcher from every watch set', async () => {
    const h = setup()
    const t1 = await h.svc.open('c1', 'chat1', 80, 24)
    const t2 = await h.svc.open('c1', 'chat1', 80, 24)
    await h.svc.attach('c2', t1.info.id)
    h.svc.detach('c2', t1.info.id)
    h.svc.dropConnection('c1')
    h.ptys[0].emit('a')
    h.ptys[1].emit('b')
    await sleep(40)
    expect(h.sent.filter((s) => s.event === 'terminal:output')).toHaveLength(0)
    expect(t2.info.id).not.toBe(t1.info.id)
  })

  it('idle counts only unwatched time', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    h.clock.t += 13 * HOUR
    h.svc.sweep()
    expect(h.svc.list('chat1')[0].state).toBe('running')
    h.svc.detach('c1', info.id) // T
    h.clock.t += 11 * HOUR
    h.ptys[0].emit('output does not count')
    h.svc.sweep()
    expect(h.svc.list('chat1')[0].state).toBe('running')
    h.clock.t += HOUR + 1
    h.svc.sweep()
    const ended = h.svc.list('chat1')[0]
    expect(ended).toMatchObject({ state: 'ended', endedBy: 'idle' })
    expect(h.ptys[0].kills[0]).toBe('SIGHUP')
    expect(h.changes.at(-1)?.info.endedBy).toBe('idle')
  })

  it('a connection that dropped while open was preparing never becomes a watcher, so the shell can go idle', async () => {
    const h = setup({
      prepare: async () => {
        await sleep(1)
        h.gone.add('c1') // dropConnection already ran: there was no record to unwatch
      }
    })
    await h.svc.open('c1', 'chat1', 80, 24)
    h.clock.t += 13 * HOUR
    h.svc.sweep()
    expect(h.svc.list('chat1')[0]).toMatchObject({ state: 'ended', endedBy: 'idle' })
  })

  it('sweep prunes watchers whose connection is gone, then the idle clock runs', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    await h.svc.attach('c2', info.id)
    h.svc.detach('c1', info.id)
    h.gone.add('c2') // the socket closed without a detach reaching the service
    h.clock.t += 13 * HOUR
    h.svc.sweep() // prunes c2; the clock restarts here
    expect(h.svc.list('chat1')[0].state).toBe('running')
    h.clock.t += 13 * HOUR
    h.svc.sweep()
    expect(h.svc.list('chat1')[0]).toMatchObject({ state: 'ended', endedBy: 'idle' })
  })

  it('sweep keeps a watcher whose connection is alive', async () => {
    const h = setup()
    await h.svc.open('c1', 'chat1', 80, 24)
    h.clock.t += 30 * HOUR
    h.svc.sweep()
    expect(h.svc.list('chat1')[0].state).toBe('running')
  })

  it('input restarts the idle clock', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    h.svc.detach('c1', info.id)
    h.clock.t += 11 * HOUR
    h.svc.input(info.id, 'ls\r')
    h.clock.t += 11 * HOUR
    h.svc.sweep()
    expect(h.svc.list('chat1')[0].state).toBe('running')
    h.clock.t += HOUR + 1
    h.svc.sweep()
    expect(h.svc.list('chat1')[0].endedBy).toBe('idle')
  })

  it('a terminal that exits is kept as ended for 24 h', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    h.clock.t += 5
    h.ptys[0].exit(3)
    const [rec] = h.svc.list('chat1')
    expect(rec).toMatchObject({ state: 'ended', endedBy: 'exit', exitCode: 3, endedAt: h.clock.t })
    expect(h.changes.at(-1)?.info.state).toBe('ended')
    expect(h.svc.runningCount()).toBe(0)
    h.clock.t += TERMINAL_ENDED_KEEP_MS - 1
    h.svc.sweep()
    expect(h.svc.list('chat1')).toHaveLength(1)
    h.clock.t += 1
    h.svc.sweep()
    expect(h.svc.list('chat1')).toHaveLength(0)
    await expect(h.svc.attach('c1', info.id)).rejects.toThrow('Terminal not found')
  })

  it('output already batched is sent before the exit is announced', async () => {
    const h = setup()
    await h.svc.open('c1', 'chat1', 80, 24)
    h.ptys[0].emit('bye')
    h.ptys[0].exit(0)
    expect(outputsTo(h, 'c1')).toEqual(['bye'])
  })

  it('an ended terminal still gives its screen, but takes no input or resize', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    h.ptys[0].emit('last words')
    h.ptys[0].exit(0)
    const a = await h.svc.attach('c2', info.id)
    expect(a.snapshot).toContain('last words')
    expect(a.info.state).toBe('ended')
    expect(() => h.svc.input(info.id, 'x')).toThrow('Terminal not found')
    expect(() => h.svc.resize(info.id, 10, 10)).toThrow('Terminal not found')
  })

  it('endChat ends running, forgets ended, and returns how many were running', async () => {
    const h = setup()
    await h.svc.open('c1', 'chat1', 80, 24)
    await h.svc.open('c1', 'chat1', 80, 24)
    await h.svc.open('c1', 'chat2', 80, 24)
    h.ptys[0].exit(0) // ended already
    const before = h.changes.length
    expect(h.svc.endChat('chat1', 'archive')).toBe(1)
    expect(h.ptys[1].kills).toEqual(['SIGHUP'])
    expect(h.svc.list('chat1')).toEqual([])
    expect(h.changes.slice(before).map((c) => c.info.endedBy)).toEqual(['archive'])
    expect(h.svc.list('chat2')).toHaveLength(1)
    expect(h.svc.runningByChat()).toEqual({ chat2: 1 })
  })

  it('endAll ends everything', async () => {
    const h = setup()
    await h.svc.open('c1', 'chat1', 80, 24)
    await h.svc.open('c1', 'chat2', 80, 24)
    expect(h.svc.endAll('shutdown')).toBe(2)
    expect(h.svc.runningCount()).toBe(0)
    expect(h.svc.list('chat1')).toEqual([])
    expect(h.changes.filter((c) => c.info.endedBy === 'shutdown')).toHaveLength(2)
  })

  it('close kills with SIGHUP, then SIGKILL after 2 s if the shell has not exited, and forgets the record', async () => {
    vi.useFakeTimers()
    const h = setup({ prepare: async () => {} })
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    h.svc.close(info.id)
    expect(h.ptys[0].kills).toEqual(['SIGHUP'])
    expect(h.changes.at(-1)?.info).toMatchObject({ state: 'ended', endedBy: 'user' })
    expect(h.svc.list('chat1')).toEqual([])
    vi.advanceTimersByTime(2000)
    expect(h.ptys[0].kills).toEqual(['SIGHUP', 'SIGKILL'])
  })

  it('close does not SIGKILL a shell that exited in time, and a late exit changes nothing', async () => {
    vi.useFakeTimers()
    const h = setup({ prepare: async () => {} })
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    h.svc.close(info.id)
    const n = h.changes.length
    h.ptys[0].exit(0)
    vi.advanceTimersByTime(5000)
    expect(h.ptys[0].kills).toEqual(['SIGHUP'])
    expect(h.changes).toHaveLength(n)
  })

  it('close of an ended terminal just forgets it; of an unknown id is quiet', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    h.ptys[0].exit(0)
    h.svc.close(info.id)
    expect(h.svc.list('chat1')).toEqual([])
    expect(h.ptys[0].kills).toEqual([])
    expect(() => h.svc.close(info.id)).not.toThrow()
  })

  it('input writes byte-exact and resize reaches the pty and the screen', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    h.svc.input(info.id, '\x03a\x1b[A')
    expect(h.ptys[0].writes).toEqual(['\x03a\x1b[A'])
    h.svc.resize(info.id, 120, 40)
    expect(h.ptys[0].resizes).toEqual([[120, 40]])
    expect(h.svc.list('chat1')[0]).toMatchObject({ cols: 120, rows: 40 })
    expect((await h.svc.attach('c2', info.id)).info).toMatchObject({ cols: 120, rows: 40 })
    expect(() => h.svc.input('t_ffffffffff', 'x')).toThrow('Terminal not found')
    expect(() => h.svc.resize('t_ffffffffff', 1, 1)).toThrow('Terminal not found')
  })

  it('a failing spawn gives a clear error and leaves no record or count', async () => {
    const h = setup({
      spawn: async () => () => {
        throw new Error('posix_spawnp failed.')
      }
    })
    await expect(h.svc.open('c1', 'chat1', 80, 24)).rejects.toThrow('Could not start the shell')
    expect(h.svc.list('chat1')).toEqual([])
    expect(h.svc.runningCount()).toBe(0)
  })

  it('list keeps tab order and info is a copy', async () => {
    const h = setup()
    const a = await h.svc.open('c1', 'chat1', 80, 24)
    h.clock.t += 10
    const b = await h.svc.open('c1', 'chat1', 80, 24)
    const list = h.svc.list('chat1')
    expect(list.map((i) => i.id)).toEqual([a.info.id, b.info.id])
    list[0].title = 'tampered'
    expect(h.svc.list('chat1')[0].title).toBe('shell 1')
  })

  it('idle limit matches the constant', () => {
    expect(TERMINAL_IDLE_MS).toBe(12 * HOUR)
  })

  it('nothing is logged', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    h.ptys[0].emit('SECRET')
    h.svc.input(info.id, 'SECRET')
    await h.svc.attach('c2', info.id)
    await sleep(40)
    h.svc.resize(info.id, 90, 20)
    h.svc.detach('c2', info.id)
    h.ptys[0].exit(0)
    expect(h.svc.endChat('chat1', 'remove')).toBe(0)
    for (const spy of logs) expect(JSON.stringify(spy.mock.calls)).not.toContain('SECRET')
    expect(logs.every((s) => s.mock.calls.length === 0)).toBe(true)
  })
})

describe('TerminalService Run tabs', () => {
  const run = { messageId: 'm1', command: 'npm test', agent: 'dev' }
  const start = (id: string) => `\x1b]777;zumibot-run;${id};start\x07`
  const end = (id: string, code: number) => `\x1b]777;zumibot-run;${id};end;${code}\x07`

  it('runs the command through the wrapper in the login shell, with the tab titled by the command', async () => {
    const h = setup()
    const { info } = await h.svc.open('c1', 'chat1', 80, 24, run)
    expect(h.spawnArgs[0].file).toBe('/bin/sh')
    expect(h.spawnArgs[0].args.slice(-3)).toEqual(['/bin/bash', 'npm test', info.id])
    expect(h.spawnArgs[0].o.cwd).toBe('/work/a')
    expect(info).toMatchObject({ title: 'npm test', run: { messageId: 'm1', command: 'npm test', done: false, exitCode: null } })
  })

  it('reports the end marker once, with the output between the markers, and keeps the shell running', async () => {
    const h = setup()
    const ends: unknown[] = []
    h.svc.onRunEnd((e) => ends.push(e))
    const { info } = await h.svc.open('c1', 'chat1', 80, 24, run)
    h.ptys[0].emit(`$ npm test\r\n${start(info.id)}ok\r\n`)
    h.ptys[0].emit(`${end(info.id, 1)}$ `)
    h.ptys[0].emit(end(info.id, 0))
    expect(ends).toEqual([
      expect.objectContaining({
        chatId: 'chat1',
        id: info.id,
        messageId: 'm1',
        command: 'npm test',
        agent: 'dev',
        end: { kind: 'exit', code: 1 },
        outcome: 'error',
        raw: 'ok\r\n',
        rawCut: false
      })
    ])
    const last = h.changes[h.changes.length - 1].info
    expect(last).toMatchObject({ state: 'running', run: { done: true, exitCode: 1 } })
  })

  it('reports a tab closed before the command ended as stopped by the user', async () => {
    const h = setup()
    const ends: Array<{ end: unknown }> = []
    h.svc.onRunEnd((e) => ends.push(e))
    const { info } = await h.svc.open('c1', 'chat1', 80, 24, run)
    h.ptys[0].emit(start(info.id))
    h.svc.close(info.id)
    expect(ends.map((e) => e.end)).toEqual([{ kind: 'stopped', by: 'user' }])
  })

  it('sends no message when an archive ends the tab mid-run', async () => {
    const h = setup()
    const ends: Array<{ end: unknown }> = []
    h.svc.onRunEnd((e) => ends.push(e))
    await h.svc.open('c1', 'chat1', 80, 24, run)
    h.svc.endChat('chat1', 'archive')
    expect(ends.map((e) => e.end)).toEqual([null])
  })

  it('a plain tab never reports a run', async () => {
    const h = setup()
    const ends: unknown[] = []
    h.svc.onRunEnd((e) => ends.push(e))
    const { info } = await h.svc.open('c1', 'chat1', 80, 24)
    expect(info.run).toBeUndefined()
    h.ptys[0].exit(0)
    expect(ends).toEqual([])
  })
})
